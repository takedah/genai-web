import { Annotations, RemovalPolicy } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { HostedZone, IHostedZone, PrivateHostedZone } from 'aws-cdk-lib/aws-route53';
import { Construct } from 'constructs';
import { countAzs, isAzLookupPending, isVpcLookupPending, selectOneSubnetPerAz } from './subnets';
import {
  GATEWAY_VPC_ENDPOINT_NAMES,
  GatewayVpcEndpointName,
  INTERFACE_VPC_ENDPOINT_NAMES,
  InterfaceVpcEndpointName,
  OptionalVpcEndpointName,
  StandardVpcEndpointName,
} from './vpc-endpoint-names';

// Interface 型エンドポイントは 1 つあたり月額約 $20（2 AZ）の固定費がかかるため、
// SDK 呼び出しの実態があるサービスのみ定義する。
// 新しい AWS サービスを使う機能を追加した場合はここと vpc-endpoint-names.ts への追加を忘れないこと
// （closed-vpc.test.ts の期待値もあわせて更新する）。
const VPC_ENDPOINTS: Record<StandardVpcEndpointName, ec2.InterfaceVpcEndpointAwsService> = {
  // VPC Endpoints required by user side (ブラウザから直接呼び出されるサービス)
  ApiGateway: ec2.InterfaceVpcEndpointAwsService.APIGATEWAY,
  Lambda: ec2.InterfaceVpcEndpointAwsService.LAMBDA,
  // Cognito VPC Endpoints (Private Link)
  CognitoIdp: ec2.InterfaceVpcEndpointAwsService.COGNITO_IDP,
  CognitoIdentity: new ec2.InterfaceVpcEndpointAwsService('cognito-identity'),
  // VPC Endpoints required by app side (VPC 内の Lambda / Fargate から呼び出されるサービス)
  Bedrock: ec2.InterfaceVpcEndpointAwsService.BEDROCK_RUNTIME,
  Transcribe: ec2.InterfaceVpcEndpointAwsService.TRANSCRIBE,
  S3: ec2.InterfaceVpcEndpointAwsService.S3,
  Ecr: ec2.InterfaceVpcEndpointAwsService.ECR,
  EcrDocker: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
  CloudWatchLogs: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
  // CloudWatch メトリクス（monitoring）。invokeExApp が外部 AI アプリの応答を受けた直後に
  // 必ず PutMetricData を呼ぶため必須。無いと成功・失敗を問わず接続待ちで固まり、
  // エラーにならないまま Lambda がタイムアウトする（2026-09-13 に実際に発生）。
  // CloudWatchLogs（logs）とは別サービスなので、両方必要。
  CloudWatch: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_MONITORING,
  Sts: ec2.InterfaceVpcEndpointAwsService.STS,
  // Additional endpoints required for fork-specific features
  SecretsManager: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
  Sqs: ec2.InterfaceVpcEndpointAwsService.SQS,
  Kms: ec2.InterfaceVpcEndpointAwsService.KMS,
};

// 特定のパラメータを設定した場合にのみ必要なエンドポイント。
// 使わない環境で常時作ると無駄な課金になるため、条件付きで作成する。
const OPTIONAL_VPC_ENDPOINTS: Record<OptionalVpcEndpointName, ec2.InterfaceVpcEndpointAwsService> =
  {
    // endpointNames（SageMaker エンドポイント）を使う場合
    SageMakerRuntime: ec2.InterfaceVpcEndpointAwsService.SAGEMAKER_RUNTIME,
    // customEmailSender を設定した場合（SES を呼ぶ Lambda はすべてこの設定時にのみ作成される）
    Ses: ec2.InterfaceVpcEndpointAwsService.EMAIL,
  };

const GATEWAY_VPC_ENDPOINTS: Record<GatewayVpcEndpointName, ec2.GatewayVpcEndpointAwsService> = {
  S3: ec2.GatewayVpcEndpointAwsService.S3,
  DynamoDb: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
};

// Lambda と ECS サービスに指定できるサブネット数の上限（AWS の仕様）
const MAX_SUBNETS = 16;

export interface ClosedVpcProps {
  // 新規作成する VPC の CIDR。vpcId を指定した場合は使わない
  readonly ipv4Cidr: string;
  // インポートする既存 VPC の ID。未指定の場合は VPC を新規作成する
  readonly vpcId?: string | null;
  // 既存 VPC の中でリソースを配置するサブネット ID。未指定の場合は Isolated サブネットを使う
  readonly subnetIds?: string[] | null;
  readonly domainName?: string | null;
  readonly hostedZoneId?: string | null;
  // 専用線/VPN 越しの利用者端末（オンプレミス）側の CIDR リスト
  readonly allowedClientCidrs?: string[];
  // SageMaker エンドポイント（stack-input の endpointNames）を使う場合に true。
  // lambda/utils/sagemakerApi.ts が sagemaker.runtime を呼ぶため、
  // 未作成のまま使うと接続待ちで固まる（CloudWatch メトリクスと同じ失敗の仕方）。
  readonly sagemakerRuntimeRequired?: boolean;
  // SES でメールを送る場合（stack-input の customEmailSender）に true。
  // lambda/utils/sesApi.ts が email を呼ぶため、未作成のまま使うと同じく接続待ちで固まる。
  readonly sesRequired?: boolean;
  // Interface 型エンドポイントを作成する AZ。未指定の場合は対象サブネットの全 AZ
  readonly vpcEndpointAzs?: string[] | null;
  // 機能設定上は不要でも作成する Interface 型エンドポイント
  readonly additionalVpcEndpoints?: InterfaceVpcEndpointName[];
  // 既存 VPC に既設のため作成しない Interface 型エンドポイント
  readonly excludedVpcEndpoints?: InterfaceVpcEndpointName[];
  // 既存 VPC に既設のため作成しない Gateway 型エンドポイント
  readonly excludedGatewayVpcEndpoints?: GatewayVpcEndpointName[];
  // 既存 VPC に既設の execute-api エンドポイントの ID。指定した場合は新規作成せずに取り込む
  readonly existingApiGatewayVpcEndpointId?: string | null;
}

export class ClosedVpc extends Construct {
  public readonly vpc: ec2.IVpc;
  // Lambda / ALB / Fargate / VPC エンドポイントを配置するサブネット
  public readonly vpcSubnets: ec2.SubnetSelection;
  public readonly apiGatewayVpcEndpoint: ec2.IInterfaceVpcEndpoint;
  public readonly hostedZone: IHostedZone | undefined;

  constructor(scope: Construct, id: string, props: ClosedVpcProps) {
    super(scope, id);

    const vpc = props.vpcId
      ? ec2.Vpc.fromLookup(this, 'ImportedVpc', { vpcId: props.vpcId })
      : this.createVpc(props.ipv4Cidr);
    this.vpc = vpc;

    this.vpcSubnets =
      props.vpcId && !isVpcLookupPending(vpc)
        ? this.selectImportedSubnets(vpc, props.subnetIds)
        : { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };

    const gatewayEndpointNames = GATEWAY_VPC_ENDPOINT_NAMES.filter(
      (name) => !props.excludedGatewayVpcEndpoints?.includes(name),
    );
    for (const name of gatewayEndpointNames) {
      vpc.addGatewayEndpoint(`${name}GatewayEndpoint`, {
        service: GATEWAY_VPC_ENDPOINTS[name],
        // 既存 VPC では、このアプリと無関係なサブネットのルートテーブルを変更しない
        ...(props.vpcId ? { subnets: [this.vpcSubnets] } : {}),
      });
    }
    if (props.vpcId && !isVpcLookupPending(vpc) && gatewayEndpointNames.length > 0) {
      this.warnSharedRouteTables(gatewayEndpointNames);
    }

    this.apiGatewayVpcEndpoint = this.createInterfaceEndpoints(props);

    if (props.domainName) {
      if (props.hostedZoneId) {
        // 既存のプライベートホストゾーンを取り込む。
        // A レコードは Name=domainName / HostedZoneId=hostedZoneId で作成されるため、
        // domainName がそのゾーンに含まれる名前であればよい（ゾーン名と完全一致でも、
        // domainName の親ゾーン（例: ゾーン genai.example.internal に
        // web.genai.example.internal を作る）でもよい）。
        // また、名前解決を行うネットワーク（VPC）にそのゾーンが関連付け済みであることが前提。
        // 関連付けはこのスタックでは行わない。クロスアカウントの場合は
        // create-vpc-association-authorization → associate-vpc-with-hosted-zone を別途実施する。
        this.hostedZone = HostedZone.fromHostedZoneAttributes(this, 'HostedZone', {
          hostedZoneId: props.hostedZoneId,
          zoneName: props.domainName,
        });
      } else {
        this.hostedZone = new PrivateHostedZone(this, 'HostedZone', {
          vpc,
          zoneName: props.domainName,
        });
      }
    }
  }

  private createVpc(ipv4Cidr: string): ec2.IVpc {
    const vpc = new ec2.Vpc(this, 'ClosedVpc', {
      ipAddresses: ec2.IpAddresses.cidr(ipv4Cidr),
      maxAzs: 2,
      subnetConfiguration: [
        {
          name: 'isolated',
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 20,
        },
      ],
    });

    // 閉域では通信の到達性の問題調査（SG・エンドポイント設定漏れ等）が難しいため、フローログを残す。
    // 既存 VPC をインポートする場合は VPC の管理者が設定するものなので、ここでは作成しない
    const flowLogGroup = new LogGroup(this, 'FlowLogGroup', {
      retention: RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    vpc.addFlowLog('FlowLog', {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(flowLogGroup),
      trafficType: ec2.FlowLogTrafficType.ALL,
    });

    return vpc;
  }

  /**
   * 既存 VPC の中で、リソースを配置するサブネットを決める。Lookup の完了後にだけ呼び出すこと。
   */
  private selectImportedSubnets(vpc: ec2.IVpc, subnetIds?: string[] | null): ec2.SubnetSelection {
    // ALB と Resolver エンドポイントは 2 つ以上の AZ を必要とする
    if (!subnetIds) {
      if (countAzs(vpc.isolatedSubnets) < 2) {
        throw new Error(
          `VPC ${vpc.vpcId} does not have isolated subnets in at least 2 availability zones. ` +
            'Specify closedNetworkSubnetIds explicitly (subnets with a default route to a Transit Gateway etc. are not treated as isolated).',
        );
      }
      if (vpc.isolatedSubnets.length > MAX_SUBNETS) {
        throw new Error(
          `VPC ${vpc.vpcId} has ${vpc.isolatedSubnets.length} isolated subnets, but Lambda and ECS accept at most ${MAX_SUBNETS}. ` +
            'Specify closedNetworkSubnetIds explicitly.',
        );
      }
      return { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };
    }

    const publicSubnetIds = vpc.publicSubnets.map((subnet) => subnet.subnetId);
    const specifiedPublicSubnetIds = subnetIds.filter((id) => publicSubnetIds.includes(id));
    if (specifiedPublicSubnetIds.length > 0) {
      throw new Error(
        `closedNetworkSubnetIds must not contain public subnets: ${specifiedPublicSubnetIds.join(', ')}`,
      );
    }

    // TGW などへのデフォルトルートを持つ閉域サブネットは、CDK では privateSubnets に分類される
    const candidates = [...vpc.isolatedSubnets, ...vpc.privateSubnets];
    const missingSubnetIds: string[] = [];
    const subnets: ec2.ISubnet[] = [];
    for (const id of subnetIds) {
      const subnet = candidates.find((candidate) => candidate.subnetId === id);
      if (subnet) {
        subnets.push(subnet);
      } else {
        missingSubnetIds.push(id);
      }
    }
    if (missingSubnetIds.length > 0) {
      throw new Error(
        `closedNetworkSubnetIds not found in VPC ${vpc.vpcId}: ${missingSubnetIds.join(', ')}. ` +
          'If the subnets were created recently, clear the cached VPC lookup in cdk.context.json.',
      );
    }

    if (countAzs(subnets) < 2) {
      throw new Error('closedNetworkSubnetIds must span at least 2 availability zones');
    }

    return { subnets };
  }

  /**
   * Gateway 型エンドポイントの経路が、このアプリで使わないサブネットにも適用される場合に警告する。
   *
   * 経路はルートテーブル単位で追加されるため、ルートテーブルを共有するサブネットの
   * 対象サービス（S3・DynamoDB）への通信も Gateway 型エンドポイント経由に変わる。
   */
  private warnSharedRouteTables(gatewayEndpointNames: GatewayVpcEndpointName[]): void {
    const { subnets } = this.vpc.selectSubnets(this.vpcSubnets);
    const subnetIds = new Set(subnets.map((subnet) => subnet.subnetId));
    const routeTableIds = new Set(subnets.map((subnet) => subnet.routeTable.routeTableId));

    const affectedSubnets = [
      ...this.vpc.publicSubnets,
      ...this.vpc.privateSubnets,
      ...this.vpc.isolatedSubnets,
    ].filter(
      (subnet) =>
        !subnetIds.has(subnet.subnetId) && routeTableIds.has(subnet.routeTable.routeTableId),
    );
    if (affectedSubnets.length === 0) {
      return;
    }

    const affected = affectedSubnets
      .map((subnet) => `${subnet.subnetId} (${subnet.routeTable.routeTableId})`)
      .join(', ');
    Annotations.of(this).addWarningV2(
      'genai-web:closedNetworkSharedRouteTable',
      `The gateway VPC endpoints (${gatewayEndpointNames.join(', ')}) also change the routes of other subnets sharing a route table with the selected subnets: ${affected}. ` +
        'Confirm the impact with the VPC administrator before deploying.',
    );
  }

  /**
   * Interface 型エンドポイントを配置するサブネットを決める（1 つの AZ につき最大 1 つ）。
   */
  private selectEndpointSubnets({ vpcId, vpcEndpointAzs }: ClosedVpcProps): ec2.ISubnet[] {
    const subnets = selectOneSubnetPerAz(this.vpc, this.vpcSubnets);

    // Lookup が完了していない初回はダミーの AZ になるため検証しない
    const isLookupPending = vpcId ? isVpcLookupPending(this.vpc) : isAzLookupPending(this);
    if (!vpcEndpointAzs || isLookupPending) {
      return subnets;
    }

    const availableAzs = subnets.map((subnet) => subnet.availabilityZone);
    const missingAzs = vpcEndpointAzs.filter((az) => !availableAzs.includes(az));
    if (missingAzs.length > 0) {
      throw new Error(
        `closedNetworkVpcEndpointAzs has no matching subnet in: ${missingAzs.join(', ')} ` +
          `(available: ${availableAzs.join(', ')})`,
      );
    }

    return ec2.SubnetFilter.availabilityZones(vpcEndpointAzs).selectSubnets(subnets);
  }

  /**
   * 新規作成が必要な Interface 型エンドポイントの識別名を返す。
   */
  private resolveInterfaceEndpointNames(props: ClosedVpcProps): InterfaceVpcEndpointName[] {
    const optionalEndpoints: Record<OptionalVpcEndpointName, boolean> = {
      SageMakerRuntime: props.sagemakerRuntimeRequired ?? false,
      Ses: props.sesRequired ?? false,
    };
    // 条件付きでないエンドポイントは常に必要とみなす
    const required: Partial<Record<InterfaceVpcEndpointName, boolean>> = optionalEndpoints;

    return INTERFACE_VPC_ENDPOINT_NAMES.filter((name) => {
      if (name === 'ApiGateway' && props.existingApiGatewayVpcEndpointId) {
        return false;
      }
      if (props.excludedVpcEndpoints?.includes(name)) {
        return false;
      }
      return (required[name] ?? true) || (props.additionalVpcEndpoints?.includes(name) ?? false);
    });
  }

  /**
   * Interface 型エンドポイントを作成し、Private API に使う execute-api エンドポイントを返す。
   */
  private createInterfaceEndpoints(props: ClosedVpcProps): ec2.IInterfaceVpcEndpoint {
    const services = { ...VPC_ENDPOINTS, ...OPTIONAL_VPC_ENDPOINTS };
    const names = this.resolveInterfaceEndpointNames(props);
    const created: Partial<Record<InterfaceVpcEndpointName, ec2.InterfaceVpcEndpoint>> = {};

    // すべて既設のものを使う場合は、使われない SG を残さない
    if (names.length > 0) {
      const securityGroup = this.createEndpointSecurityGroup(props.allowedClientCidrs);
      const subnets = this.selectEndpointSubnets(props);

      for (const name of names) {
        created[name] = new ec2.InterfaceVpcEndpoint(this, `VpcEndpoint${name}`, {
          vpc: this.vpc,
          service: services[name],
          subnets: { subnets },
          securityGroups: [securityGroup],
          privateDnsEnabled: true,
        });
      }
    }

    if (created.ApiGateway) {
      return created.ApiGateway;
    }
    if (!props.existingApiGatewayVpcEndpointId) {
      throw new Error(
        'existingApiGatewayVpcEndpointId is required when the ApiGateway VPC endpoint is excluded',
      );
    }
    return ec2.InterfaceVpcEndpoint.fromInterfaceVpcEndpointAttributes(
      this,
      'ExistingApiGatewayVpcEndpoint',
      { vpcEndpointId: props.existingApiGatewayVpcEndpointId, port: 443 },
    );
  }

  private createEndpointSecurityGroup(allowedClientCidrs: string[] = []): ec2.SecurityGroup {
    const securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      vpc: this.vpc,
    });

    securityGroup.addIngressRule(ec2.Peer.ipv4(this.vpc.vpcCidrBlock), ec2.Port.tcp(443));

    // ブラウザは Cognito・API Gateway・Lambda・S3（署名付き URL）を VPC エンドポイント経由で
    // 直接呼び出すため、専用線/VPN 越しのオンプレミス端末の CIDR も許可する
    for (const cidr of allowedClientCidrs) {
      securityGroup.addIngressRule(ec2.Peer.ipv4(cidr), ec2.Port.tcp(443));
    }

    return securityGroup;
  }
}
