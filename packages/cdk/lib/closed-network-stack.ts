import { CfnOutput, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { IHostedZone } from 'aws-cdk-lib/aws-route53';
import { Construct } from 'constructs';
import { ClosedResolver, ClosedVpc } from './construct/closedNetwork';
import { StackInput } from './stack-input';

export interface ClosedNetworkStackProps extends StackProps {
  readonly params: StackInput;
}

export class ClosedNetworkStack extends Stack {
  public readonly vpc: ec2.IVpc;
  public readonly vpcSubnets: ec2.SubnetSelection;
  public readonly apiGatewayVpcEndpoint: ec2.IInterfaceVpcEndpoint;
  public readonly hostedZone: IHostedZone | undefined;

  constructor(scope: Construct, id: string, props: ClosedNetworkStackProps) {
    super(scope, id, props);

    const {
      closedNetworkVpcCidr,
      closedNetworkVpcId,
      closedNetworkSubnetIds,
      closedNetworkDomainName,
      closedNetworkPrivateHostedZoneId,
      closedNetworkAllowedClientCidrs,
      closedNetworkVpcEndpointAzs,
      closedNetworkAdditionalVpcEndpoints,
      closedNetworkExcludedVpcEndpoints,
      closedNetworkExcludedGatewayVpcEndpoints,
      closedNetworkExistingApiGatewayVpcEndpointId,
      closedNetworkCreateResolverEndpoint,
      closedNetworkResolverAllowedCidrs,
      endpointNames,
      customEmailSender,
      modelRegion,
    } = props.params;

    if (this.region !== modelRegion) {
      throw new Error(
        `The app region and modelRegion must match in closed network mode (got ${this.region} vs ${modelRegion}).`,
      );
    }

    const closedVpc = new ClosedVpc(this, 'ClosedVpc', {
      ipv4Cidr: closedNetworkVpcCidr,
      vpcId: closedNetworkVpcId,
      subnetIds: closedNetworkSubnetIds,
      domainName: closedNetworkDomainName,
      hostedZoneId: closedNetworkPrivateHostedZoneId,
      allowedClientCidrs: closedNetworkAllowedClientCidrs,
      sagemakerRuntimeRequired: endpointNames.length > 0,
      sesRequired: Boolean(customEmailSender),
      vpcEndpointAzs: closedNetworkVpcEndpointAzs,
      additionalVpcEndpoints: closedNetworkAdditionalVpcEndpoints,
      excludedVpcEndpoints: closedNetworkExcludedVpcEndpoints,
      excludedGatewayVpcEndpoints: closedNetworkExcludedGatewayVpcEndpoints,
      existingApiGatewayVpcEndpointId: closedNetworkExistingApiGatewayVpcEndpointId,
    });

    this.vpc = closedVpc.vpc;
    this.vpcSubnets = closedVpc.vpcSubnets;
    this.apiGatewayVpcEndpoint = closedVpc.apiGatewayVpcEndpoint;
    this.hostedZone = closedVpc.hostedZone;

    if (closedNetworkCreateResolverEndpoint) {
      const closedResolver = new ClosedResolver(this, 'ClosedResolver', {
        vpc: this.vpc,
        vpcSubnets: this.vpcSubnets,
        vpcCidr: closedNetworkVpcId ? this.vpc.vpcCidrBlock : closedNetworkVpcCidr,
        allowedClientCidrs: closedNetworkAllowedClientCidrs,
        resolverAllowedCidrs: closedNetworkResolverAllowedCidrs,
      });

      new CfnOutput(this, 'ResolverEndpointId', {
        value: closedResolver.resolverEndpoint.attrResolverEndpointId,
        description: 'Route 53 Resolver inbound endpoint ID (forward on-premises DNS queries here)',
      });
    }

    // 既存 VPC のルートや TGW アタッチメントは VPC の管理者が管理するため、エクスポートしない
    if (!closedNetworkVpcId) {
      this.exportNetworkIds();
    }
  }

  private exportNetworkIds(): void {
    // デプロイ後に別の CloudFormation スタックでオンプレミス向けルートなどを
    // 追加するためのエクスポート。ルートは CDK 作成のルートテーブルへ AWS::EC2::Route で追加する
    new CfnOutput(this, 'VpcId', {
      value: this.vpc.vpcId,
      description: 'Closed network VPC ID (for TGW attachment)',
      exportName: `${this.stackName}-VpcId`,
    });

    this.vpc.isolatedSubnets.forEach((subnet, index) => {
      new CfnOutput(this, `IsolatedSubnetId${index}`, {
        value: subnet.subnetId,
        description: `Isolated subnet ID in ${subnet.availabilityZone} (for TGW attachment)`,
        exportName: `${this.stackName}-SubnetId-${subnet.availabilityZone}`,
      });

      new CfnOutput(this, `IsolatedSubnetRouteTableId${index}`, {
        value: subnet.routeTable.routeTableId,
        description: `Route table ID of isolated subnet in ${subnet.availabilityZone} (add on-premises routes here)`,
        exportName: `${this.stackName}-RouteTableId-${subnet.availabilityZone}`,
      });
    });
  }
}
