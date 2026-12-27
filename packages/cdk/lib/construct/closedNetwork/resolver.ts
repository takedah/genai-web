import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { CfnResolverEndpoint } from 'aws-cdk-lib/aws-route53resolver';
import { Construct } from 'constructs';
import ipaddr from 'ipaddr.js';
import { isVpcLookupPending, selectOneSubnetPerAz } from './subnets';

// インバウンドエンドポイントに設定する IP アドレス（サブネット）の数
const MIN_IP_ADDRESSES = 2;
const MAX_IP_ADDRESSES = 10;

/**
 * CIDR のホスト部を 0 に揃える。
 */
const toNetworkCidr = (cidr: string): string =>
  `${ipaddr.IPv4.networkAddressFromCIDR(cidr)}/${cidr.split('/')[1]}`;

export interface ClosedResolverProps {
  readonly vpc: ec2.IVpc;
  readonly vpcSubnets: ec2.SubnetSelection;
  // VPC の CIDR の実際の値。新規作成する VPC の vpcCidrBlock はデプロイ時に決まる参照値で、
  // ほかの CIDR と比べられないため、重複の判定用に受け取る
  readonly vpcCidr: string;
  // 専用線/VPN 越しの利用者端末（オンプレミス）側の CIDR リスト
  readonly allowedClientCidrs?: string[];
  // 上記に加えて問い合わせを許可する、オンプレミスの DNS サーバーなどの CIDR リスト
  readonly resolverAllowedCidrs?: string[];
}

/**
 * オンプレミスの DNS サーバーからの条件付きフォワードを受ける、
 * Route 53 Resolver のインバウンドエンドポイント。
 */
export class ClosedResolver extends Construct {
  public readonly resolverEndpoint: CfnResolverEndpoint;

  constructor(scope: Construct, id: string, props: ClosedResolverProps) {
    super(scope, id);

    const subnets = selectOneSubnetPerAz(props.vpc, props.vpcSubnets).slice(0, MAX_IP_ADDRESSES);
    if (!isVpcLookupPending(props.vpc) && subnets.length < MIN_IP_ADDRESSES) {
      throw new Error(
        `Route 53 Resolver inbound endpoint requires subnets in at least ${MIN_IP_ADDRESSES} availability zones (got ${subnets.length})`,
      );
    }

    const securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      vpc: props.vpc,
      description: 'Route 53 Resolver inbound endpoint',
    });

    // 利用者端末と DNS サーバーの CIDR は重複して指定されることがあるため、重複を除く。
    // AWS は 10.0.0.53/24 と 10.0.0.0/24 を同じルールとして扱うため、表記を揃えてから比較する
    const additionalCidrs = new Set(
      [...(props.allowedClientCidrs ?? []), ...(props.resolverAllowedCidrs ?? [])].map(
        toNetworkCidr,
      ),
    );
    additionalCidrs.delete(toNetworkCidr(props.vpcCidr));
    for (const cidr of [props.vpc.vpcCidrBlock, ...additionalCidrs]) {
      securityGroup.addIngressRule(ec2.Peer.ipv4(cidr), ec2.Port.tcp(53));
      securityGroup.addIngressRule(ec2.Peer.ipv4(cidr), ec2.Port.udp(53));
    }

    this.resolverEndpoint = new CfnResolverEndpoint(this, 'InboundEndpoint', {
      direction: 'INBOUND',
      ipAddresses: subnets.map((subnet) => ({ subnetId: subnet.subnetId })),
      securityGroupIds: [securityGroup.securityGroupId],
    });
  }
}
