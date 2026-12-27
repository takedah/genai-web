import * as cdk from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import {
  ClosedVpc,
  type ClosedVpcProps,
  INTERFACE_VPC_ENDPOINT_NAMES,
} from '../../lib/construct/closedNetwork';
import {
  availabilityZonesContext,
  IMPORTED_VPC_ID,
  importedVpcContext,
  TEST_ENV,
} from '../helpers/imported-vpc';

type VpcEndpoint = {
  Properties: {
    ServiceName?: unknown;
    VpcEndpointType?: string;
    SubnetIds?: unknown[];
    RouteTableIds?: unknown[];
  };
};

const buildClosedVpc = (
  props: Partial<ClosedVpcProps> = {},
  context: Record<string, unknown> = {},
) => {
  const app = new cdk.App({ context });
  const stack = new cdk.Stack(app, 'TestStack', { env: TEST_ENV });
  const closedVpc = new ClosedVpc(stack, 'ClosedVpc', { ipv4Cidr: '10.1.0.0/16', ...props });
  return { app, stack, closedVpc };
};

const findEndpoints = (stack: cdk.Stack) => {
  const endpoints = Object.values(
    Template.fromStack(stack).findResources('AWS::EC2::VPCEndpoint'),
  ) as VpcEndpoint[];
  return {
    interfaceEndpoints: endpoints.filter((e) => e.Properties.VpcEndpointType === 'Interface'),
    gatewayEndpoints: endpoints.filter((e) => e.Properties.VpcEndpointType === 'Gateway'),
  };
};

const hasService = (endpoints: VpcEndpoint[], suffix: string) =>
  endpoints.some((e) => JSON.stringify(e.Properties.ServiceName).includes(`.${suffix}"`));

describe('ClosedVpc Construct', () => {
  test('hostedZoneId 未指定の場合は PrivateHostedZone を新規作成する', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    const closedVpc = new ClosedVpc(stack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
      domainName: 'genai.example.internal',
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::Route53::HostedZone', 1);
    template.hasResourceProperties('AWS::Route53::HostedZone', {
      Name: 'genai.example.internal.',
    });
    expect(closedVpc.hostedZone).toBeDefined();
    expect(closedVpc.hostedZone!.zoneName).toBe('genai.example.internal');
  });

  test('hostedZoneId 指定の場合は既存ゾーンを取り込み、新規ゾーンは作成しない', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    const closedVpc = new ClosedVpc(stack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
      domainName: 'genai.example.internal',
      hostedZoneId: 'Z0123456789ABCDEFGHIJ',
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
    // 既存ゾーンが hostedZone として公開され、HTTPS リスナーや A レコード作成に使えること
    expect(closedVpc.hostedZone).toBeDefined();
    expect(closedVpc.hostedZone!.hostedZoneId).toBe('Z0123456789ABCDEFGHIJ');
    expect(closedVpc.hostedZone!.zoneName).toBe('genai.example.internal');
  });

  test('閉域用の VPC エンドポイント一式とフローログが作成される', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    new ClosedVpc(stack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
    });

    const template = Template.fromStack(stack);
    const endpoints = Object.values(template.findResources('AWS::EC2::VPCEndpoint')) as {
      Properties: { VpcEndpointType?: string; PrivateDnsEnabled?: boolean };
    }[];

    const interfaceEndpoints = endpoints.filter(
      (e) => e.Properties.VpcEndpointType === 'Interface',
    );
    const gatewayEndpoints = endpoints.filter((e) => e.Properties.VpcEndpointType !== 'Interface');

    // closed-vpc.ts の VPC_ENDPOINTS（15 サービス）。新しい AWS サービスを使う機能を追加した場合は
    // VPC_ENDPOINTS への追加とあわせてこの期待値を更新すること
    expect(interfaceEndpoints.length).toBe(15);
    // S3 + DynamoDB の Gateway 型
    expect(gatewayEndpoints.length).toBe(2);

    // 全 Interface 型エンドポイントで Private DNS が有効であること
    // （アプリが通常のサービスエンドポイント名のまま閉域経路を使うための前提）
    for (const endpoint of interfaceEndpoints) {
      expect(endpoint.Properties.PrivateDnsEnabled).toBe(true);
    }

    // 閉域の疎通調査用にフローログが有効であること
    template.resourceCountIs('AWS::EC2::FlowLog', 1);
  });

  test('allowedClientCidrs がエンドポイント共通 SG の許可対象に追加される', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    new ClosedVpc(stack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
      allowedClientCidrs: ['172.16.0.0/12', '192.168.10.0/24'],
    });

    const template = Template.fromStack(stack);
    const securityGroups = Object.values(template.findResources('AWS::EC2::SecurityGroup')) as {
      Properties: {
        SecurityGroupIngress?: { CidrIp?: unknown; FromPort?: number; ToPort?: number }[];
      };
    }[];

    // エンドポイント共通 SG（VPC CIDR + クライアント CIDR ×2 の計 3 ルールを持つ SG）を特定
    const endpointSg = securityGroups.find(
      (sg) => (sg.Properties.SecurityGroupIngress ?? []).length === 3,
    );
    expect(endpointSg).toBeDefined();

    const cidrs = (endpointSg!.Properties.SecurityGroupIngress ?? []).map((r) => r.CidrIp);
    // オンプレミス端末側 CIDR が 443 で許可されていること
    expect(cidrs).toContain('172.16.0.0/12');
    expect(cidrs).toContain('192.168.10.0/24');
    for (const rule of endpointSg!.Properties.SecurityGroupIngress ?? []) {
      expect(rule.FromPort).toBe(443);
      expect(rule.ToPort).toBe(443);
    }
  });

  test('Lambda が使う AWS サービスのエンドポイントが揃っている', () => {
    // エンドポイントが無いサービスを Lambda が呼ぶと、エラーにならず接続待ちで固まり
    // Lambda のタイムアウトまで到達する（原因が非常に分かりにくい）。
    // 2026-09-13 に monitoring（CloudWatch メトリクス）の取りこぼしで実際に発生した。
    // lambda 配下の @aws-sdk/client-* に対応するサービスをここで押さえる。
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    new ClosedVpc(stack, 'ClosedVpc', { ipv4Cidr: '10.1.0.0/16' });

    const template = Template.fromStack(stack);
    const serviceNames = Object.values(template.findResources('AWS::EC2::VPCEndpoint')).map((e) =>
      JSON.stringify((e as { Properties: { ServiceName?: unknown } }).Properties.ServiceName),
    );
    const hasService = (suffix: string) =>
      serviceNames.some((n) => n.includes(`.${suffix}"`) || n.includes(`.${suffix}\\`));

    // client-cloudwatch（PutMetricData）。logs とは別サービスである点に注意
    expect(hasService('monitoring')).toBe(true);
    // client-cloudwatch-logs
    expect(hasService('logs')).toBe(true);
    // その他、lambda 配下で使用している SDK クライアントに対応するもの
    for (const svc of [
      'bedrock-runtime',
      'cognito-identity',
      'cognito-idp',
      'kms',
      'secretsmanager',
      'sqs',
      'sts',
      'transcribe',
    ]) {
      expect({ service: svc, present: hasService(svc) }).toEqual({ service: svc, present: true });
    }
  });

  test('SageMaker のエンドポイントは endpointNames を使う場合のみ作成される', () => {
    // 使わない環境で常時作ると無駄な課金になるため条件付き。
    // ただし作り忘れると monitoring と同じ「固まる」不具合になるため、両方向を押さえる。
    const withoutApp = new cdk.App();
    const withoutStack = new cdk.Stack(withoutApp, 'WithoutStack');
    new ClosedVpc(withoutStack, 'ClosedVpc', { ipv4Cidr: '10.1.0.0/16' });
    const withoutNames = Object.values(
      Template.fromStack(withoutStack).findResources('AWS::EC2::VPCEndpoint'),
    ).map((e) => JSON.stringify((e as { Properties: { ServiceName?: unknown } }).Properties.ServiceName));
    expect(withoutNames.some((n) => n.includes('sagemaker.runtime'))).toBe(false);

    const withApp = new cdk.App();
    const withStack = new cdk.Stack(withApp, 'WithStack');
    new ClosedVpc(withStack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
      sagemakerRuntimeRequired: true,
    });
    const withNames = Object.values(
      Template.fromStack(withStack).findResources('AWS::EC2::VPCEndpoint'),
    ).map((e) => JSON.stringify((e as { Properties: { ServiceName?: unknown } }).Properties.ServiceName));
    expect(withNames.some((n) => n.includes('sagemaker.runtime'))).toBe(true);
  });

  test('SES のエンドポイントは customEmailSender を使う場合のみ作成される', () => {
    // SES を呼ぶ Lambda は customEmailSender の設定時にのみ作成されるため条件付き。
    // SageMaker と同じく、作り忘れも余分な課金も防げるよう両方向を押さえる。
    const without = findEndpoints(buildClosedVpc().stack);
    expect(hasService(without.interfaceEndpoints, 'email')).toBe(false);

    const required = findEndpoints(buildClosedVpc({ sesRequired: true }).stack);
    expect(hasService(required.interfaceEndpoints, 'email')).toBe(true);
    expect(required.interfaceEndpoints).toHaveLength(16);
  });

  test('additionalVpcEndpoints で、機能設定上は不要なエンドポイントも作成できる', () => {
    const { interfaceEndpoints } = findEndpoints(
      buildClosedVpc({ additionalVpcEndpoints: ['Ses', 'SageMakerRuntime'] }).stack,
    );

    expect(interfaceEndpoints).toHaveLength(17);
    expect(hasService(interfaceEndpoints, 'email')).toBe(true);
    expect(hasService(interfaceEndpoints, 'sagemaker.runtime')).toBe(true);
  });

  test('additionalVpcEndpoints に標準のエンドポイントを指定しても重複して作成されない', () => {
    const { interfaceEndpoints } = findEndpoints(
      buildClosedVpc({ additionalVpcEndpoints: ['Lambda'] }).stack,
    );
    expect(interfaceEndpoints).toHaveLength(15);
  });

  test('domainName 未指定の場合は hostedZone を作成しない', () => {
    const app = new cdk.App();
    const stack = new cdk.Stack(app, 'TestStack');

    const closedVpc = new ClosedVpc(stack, 'ClosedVpc', {
      ipv4Cidr: '10.1.0.0/16',
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::Route53::HostedZone', 0);
    expect(closedVpc.hostedZone).toBeUndefined();
  });
});

describe('ClosedVpc vpcEndpointAzs', () => {
  const azContext = availabilityZonesContext([
    'ap-northeast-1a',
    'ap-northeast-1c',
    'ap-northeast-1d',
  ]);

  test('未指定の場合は全 AZ のサブネットに Interface 型エンドポイントを配置する', () => {
    const { interfaceEndpoints } = findEndpoints(buildClosedVpc({}, azContext).stack);
    for (const endpoint of interfaceEndpoints) {
      expect(endpoint.Properties.SubnetIds).toHaveLength(2);
    }
  });

  test('指定した AZ だけに絞り込み、VPC のサブネットは 2 AZ のまま維持する', () => {
    const { stack } = buildClosedVpc({ vpcEndpointAzs: ['ap-northeast-1c'] }, azContext);

    const template = Template.fromStack(stack);
    const subnets = template.findResources('AWS::EC2::Subnet', {
      Properties: { AvailabilityZone: 'ap-northeast-1c' },
    });
    const [subnetLogicalId] = Object.keys(subnets);
    expect(subnetLogicalId).toBeDefined();
    template.resourceCountIs('AWS::EC2::Subnet', 2);

    const { interfaceEndpoints, gatewayEndpoints } = findEndpoints(stack);
    expect(interfaceEndpoints).toHaveLength(15);
    for (const endpoint of interfaceEndpoints) {
      expect(endpoint.Properties.SubnetIds).toEqual([{ Ref: subnetLogicalId }]);
    }
    // Gateway 型は固定費がかからないため、絞り込みの対象にしない
    for (const endpoint of gatewayEndpoints) {
      expect(endpoint.Properties.RouteTableIds).toHaveLength(2);
    }
  });

  test('サブネットの無い AZ を含む場合はエラーになる', () => {
    // VPC は maxAzs: 2 のため 1d にはサブネットが無い
    expect(() =>
      buildClosedVpc({ vpcEndpointAzs: ['ap-northeast-1a', 'ap-northeast-1d'] }, azContext),
    ).toThrow(/no matching subnet in: ap-northeast-1d/);
  });

  test('AZ 一覧が未取得の初回 synth では検証せず、CDK に AZ 一覧の取得を要求する', () => {
    // ここでエラーになると missing context が記録されず、CDK がいつまでも AZ 一覧を取得できない
    const { app } = buildClosedVpc({ vpcEndpointAzs: ['ap-northeast-1a'] });

    const missing = app.synth().manifest.missing ?? [];
    expect(missing.map((m) => m.provider)).toContain('availability-zones');
  });
});

describe('ClosedVpc 既存 VPC のインポート', () => {
  const PRIVATE_1A = 'subnet-0000000000000001a';
  const PRIVATE_1A_2 = 'subnet-0000000000000002a';
  const PRIVATE_1C = 'subnet-0000000000000001c';
  const ISOLATED_1A = 'subnet-0000000000000011a';
  const ISOLATED_1C = 'subnet-0000000000000011c';
  const PUBLIC_1A = 'subnet-0000000000000021a';

  // TGW へのデフォルトルートを持つサブネットだけの VPC（CDK では Private に分類される）
  const privateOnlyContext = importedVpcContext({
    Private: [
      { id: PRIVATE_1A, az: 'ap-northeast-1a' },
      { id: PRIVATE_1A_2, az: 'ap-northeast-1a' },
      { id: PRIVATE_1C, az: 'ap-northeast-1c' },
    ],
  });

  const mixedContext = importedVpcContext({
    Public: [{ id: PUBLIC_1A, az: 'ap-northeast-1a' }],
    Private: [{ id: PRIVATE_1C, az: 'ap-northeast-1c' }],
    Isolated: [
      { id: ISOLATED_1A, az: 'ap-northeast-1a' },
      { id: ISOLATED_1C, az: 'ap-northeast-1c' },
    ],
  });

  const importProps = { vpcId: IMPORTED_VPC_ID, subnetIds: [PRIVATE_1A, PRIVATE_1C] };

  test('VPC・サブネット・フローログを作成せず、指定した VPC にエンドポイントを作成する', () => {
    const { stack } = buildClosedVpc(importProps, privateOnlyContext);

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::EC2::VPC', 0);
    template.resourceCountIs('AWS::EC2::Subnet', 0);
    template.resourceCountIs('AWS::EC2::FlowLog', 0);
    template.resourceCountIs('AWS::Logs::LogGroup', 0);
    template.allResourcesProperties('AWS::EC2::VPCEndpoint', { VpcId: IMPORTED_VPC_ID });
  });

  test('Private に分類されるサブネットも subnetIds で指定できる', () => {
    const { stack, closedVpc } = buildClosedVpc(importProps, privateOnlyContext);

    expect(closedVpc.vpc.selectSubnets(closedVpc.vpcSubnets).subnetIds).toEqual([
      PRIVATE_1A,
      PRIVATE_1C,
    ]);
    for (const endpoint of findEndpoints(stack).interfaceEndpoints) {
      expect(endpoint.Properties.SubnetIds).toEqual([PRIVATE_1A, PRIVATE_1C]);
    }
  });

  test('Isolated と Private を混在させて指定できる', () => {
    const { closedVpc } = buildClosedVpc(
      { vpcId: IMPORTED_VPC_ID, subnetIds: [ISOLATED_1A, PRIVATE_1C] },
      mixedContext,
    );
    expect(closedVpc.vpc.selectSubnets(closedVpc.vpcSubnets).subnetIds).toEqual([
      ISOLATED_1A,
      PRIVATE_1C,
    ]);
  });

  test('subnetIds 未指定の場合は Isolated サブネットを使う', () => {
    const { closedVpc } = buildClosedVpc({ vpcId: IMPORTED_VPC_ID }, mixedContext);
    expect(closedVpc.vpc.selectSubnets(closedVpc.vpcSubnets).subnetIds).toEqual([
      ISOLATED_1A,
      ISOLATED_1C,
    ]);
  });

  test('subnetIds 未指定で 2 AZ 以上の Isolated サブネットが無い場合は、明示指定を促すエラーになる', () => {
    expect(() => buildClosedVpc({ vpcId: IMPORTED_VPC_ID }, privateOnlyContext)).toThrow(
      /Specify closedNetworkSubnetIds/,
    );
  });

  test('subnetIds 未指定で Isolated サブネットが 16 件を超える場合は、明示指定を促すエラーになる', () => {
    // Lambda と ECS サービスに指定できるサブネットは 16 件まで
    const isolatedSubnets = (count: number) =>
      importedVpcContext({
        Isolated: Array.from({ length: count }, (_, i) => ({
          id: `subnet-${String(i).padStart(17, '0')}`,
          az: i % 2 === 0 ? 'ap-northeast-1a' : 'ap-northeast-1c',
        })),
      });

    expect(() => buildClosedVpc({ vpcId: IMPORTED_VPC_ID }, isolatedSubnets(16))).not.toThrow();
    expect(() => buildClosedVpc({ vpcId: IMPORTED_VPC_ID }, isolatedSubnets(17))).toThrow(
      /has 17 isolated subnets.*Specify closedNetworkSubnetIds/,
    );
  });

  test('同じ AZ のサブネットを複数指定しても、エンドポイントは 1 AZ につき 1 つに配置する', () => {
    // 同じ AZ のサブネットを 2 つ渡すと DuplicateSubnetsInSameZone でデプロイが失敗する
    const { stack } = buildClosedVpc(
      { vpcId: IMPORTED_VPC_ID, subnetIds: [PRIVATE_1A_2, PRIVATE_1A, PRIVATE_1C] },
      privateOnlyContext,
    );
    for (const endpoint of findEndpoints(stack).interfaceEndpoints) {
      expect(endpoint.Properties.SubnetIds).toEqual([PRIVATE_1A_2, PRIVATE_1C]);
    }
  });

  test('vpcEndpointAzs で AZ を絞り込める', () => {
    const { stack } = buildClosedVpc(
      { ...importProps, vpcEndpointAzs: ['ap-northeast-1c'] },
      privateOnlyContext,
    );
    for (const endpoint of findEndpoints(stack).interfaceEndpoints) {
      expect(endpoint.Properties.SubnetIds).toEqual([PRIVATE_1C]);
    }
  });

  test('パブリックサブネットを指定した場合はエラーになる', () => {
    expect(() =>
      buildClosedVpc({ vpcId: IMPORTED_VPC_ID, subnetIds: [PUBLIC_1A, ISOLATED_1C] }, mixedContext),
    ).toThrow(/must not contain public subnets: subnet-0000000000000021a/);
  });

  test('VPC に存在しないサブネットを指定した場合はエラーになる', () => {
    expect(() =>
      buildClosedVpc(
        { vpcId: IMPORTED_VPC_ID, subnetIds: [PRIVATE_1A, 'subnet-0ffffffffffffffff'] },
        privateOnlyContext,
      ),
    ).toThrow(/not found in VPC vpc-0123456789abcdef0: subnet-0ffffffffffffffff/);
  });

  test('1 つの AZ のサブネットだけを指定した場合はエラーになる', () => {
    expect(() =>
      buildClosedVpc(
        { vpcId: IMPORTED_VPC_ID, subnetIds: [PRIVATE_1A, PRIVATE_1A_2] },
        privateOnlyContext,
      ),
    ).toThrow(/at least 2 availability zones/);
  });

  test('Gateway 型エンドポイントは、指定したサブネットのルートテーブルだけに関連付ける', () => {
    const { stack } = buildClosedVpc(importProps, privateOnlyContext);

    const { gatewayEndpoints } = findEndpoints(stack);
    expect(gatewayEndpoints).toHaveLength(2);
    for (const endpoint of gatewayEndpoints) {
      // PRIVATE_1A_2 のルートテーブルには触れない
      expect(endpoint.Properties.RouteTableIds).toEqual([
        'rtb-0000000000000001a',
        'rtb-0000000000000001c',
      ]);
    }
  });

  describe('対象外のサブネットとルートテーブルを共有している場合', () => {
    const SHARED_ROUTE_TABLE = 'rtb-0000000000000099a';
    const sharedContext = importedVpcContext({
      Public: [{ id: PUBLIC_1A, az: 'ap-northeast-1a' }],
      Private: [
        { id: PRIVATE_1A, az: 'ap-northeast-1a', routeTableId: SHARED_ROUTE_TABLE },
        { id: PRIVATE_1A_2, az: 'ap-northeast-1a', routeTableId: SHARED_ROUTE_TABLE },
        { id: PRIVATE_1C, az: 'ap-northeast-1c' },
      ],
    });
    const findWarnings = (stack: cdk.Stack) =>
      Annotations.fromStack(stack)
        .findWarning('*', Match.stringLikeRegexp('sharing a route table'))
        .map((warning) => String(warning.entry.data));

    test('Gateway 型エンドポイントの影響を受けるサブネットを警告する', () => {
      const [warning, ...rest] = findWarnings(buildClosedVpc(importProps, sharedContext).stack);

      expect(rest).toEqual([]);
      expect(warning).toContain('S3, DynamoDb');
      expect(warning).toContain(`${PRIVATE_1A_2} (${SHARED_ROUTE_TABLE})`);
      // 使用するサブネットと、別のルートテーブルを使うサブネットは含めない
      expect(warning).not.toContain(`${PRIVATE_1A} `);
      expect(warning).not.toContain(PRIVATE_1C);
      expect(warning).not.toContain(PUBLIC_1A);
    });

    test('警告には、作成する Gateway 型エンドポイントのサービスだけを含める', () => {
      const { stack } = buildClosedVpc(
        { ...importProps, excludedGatewayVpcEndpoints: ['S3'] },
        sharedContext,
      );
      const [warning] = findWarnings(stack);
      expect(warning).toContain('DynamoDb');
      expect(warning).not.toContain('S3');
    });

    test('ルートテーブルを共有するサブネットをすべて使う場合は警告しない', () => {
      const { stack } = buildClosedVpc(
        { vpcId: IMPORTED_VPC_ID, subnetIds: [PRIVATE_1A, PRIVATE_1A_2, PRIVATE_1C] },
        sharedContext,
      );
      expect(findWarnings(stack)).toEqual([]);
    });

    test('Gateway 型エンドポイントを作成しない場合は警告しない', () => {
      const { stack } = buildClosedVpc(
        { ...importProps, excludedGatewayVpcEndpoints: ['S3', 'DynamoDb'] },
        sharedContext,
      );
      expect(findWarnings(stack)).toEqual([]);
    });
  });

  test('excludedGatewayVpcEndpoints で指定した Gateway 型エンドポイントは作成しない', () => {
    const { stack } = buildClosedVpc(
      { ...importProps, excludedGatewayVpcEndpoints: ['S3'] },
      privateOnlyContext,
    );
    const { gatewayEndpoints, interfaceEndpoints } = findEndpoints(stack);
    expect(gatewayEndpoints).toHaveLength(1);
    expect(JSON.stringify(gatewayEndpoints[0].Properties.ServiceName)).toContain('dynamodb');
    // 同名の Interface 型（S3）には影響しない
    expect(interfaceEndpoints).toHaveLength(15);
  });

  test('excludedVpcEndpoints で指定した Interface 型エンドポイントは作成しない', () => {
    const { stack } = buildClosedVpc(
      {
        ...importProps,
        sesRequired: true,
        excludedVpcEndpoints: ['CloudWatchLogs', 'Sts', 'S3', 'Ses'],
      },
      privateOnlyContext,
    );
    const { interfaceEndpoints, gatewayEndpoints } = findEndpoints(stack);
    expect(interfaceEndpoints).toHaveLength(12);
    for (const service of ['logs', 'sts', 's3', 'email']) {
      expect(hasService(interfaceEndpoints, service)).toBe(false);
    }
    expect(gatewayEndpoints).toHaveLength(2);
  });

  test('既設の execute-api エンドポイントを取り込み、新規作成しない', () => {
    const { stack, closedVpc } = buildClosedVpc(
      { ...importProps, existingApiGatewayVpcEndpointId: 'vpce-0123456789abcdef0' },
      privateOnlyContext,
    );
    const { interfaceEndpoints } = findEndpoints(stack);
    expect(interfaceEndpoints).toHaveLength(14);
    expect(hasService(interfaceEndpoints, 'execute-api')).toBe(false);
    expect(closedVpc.apiGatewayVpcEndpoint.vpcEndpointId).toBe('vpce-0123456789abcdef0');
  });

  test('ApiGateway を除外して既設の ID を指定しない場合はエラーになる', () => {
    expect(() =>
      buildClosedVpc({ ...importProps, excludedVpcEndpoints: ['ApiGateway'] }, privateOnlyContext),
    ).toThrow(/existingApiGatewayVpcEndpointId is required/);
  });

  test('すべてのエンドポイントが既設の場合は、使われない SG も作成しない', () => {
    const { stack, closedVpc } = buildClosedVpc(
      {
        ...importProps,
        excludedVpcEndpoints: [...INTERFACE_VPC_ENDPOINT_NAMES],
        excludedGatewayVpcEndpoints: ['S3', 'DynamoDb'],
        existingApiGatewayVpcEndpointId: 'vpce-0123456789abcdef0',
      },
      privateOnlyContext,
    );
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::EC2::VPCEndpoint', 0);
    template.resourceCountIs('AWS::EC2::SecurityGroup', 0);
    expect(closedVpc.apiGatewayVpcEndpoint.vpcEndpointId).toBe('vpce-0123456789abcdef0');
  });

  test('Lookup の結果が無い初回 synth ではエラーにせず、CDK に VPC の Lookup を要求する', () => {
    // 指定したサブネットや AZ はダミーのサブネットには存在しないが、ここで止めてはいけない
    const { app } = buildClosedVpc({
      ...importProps,
      vpcEndpointAzs: ['ap-northeast-1a'],
      domainName: 'genai.example.internal',
    });

    const missing = app.synth().manifest.missing ?? [];
    expect(missing).toHaveLength(1);
    expect(missing[0].provider).toBe('vpc-provider');
    expect(missing[0].props).toMatchObject({ filter: { 'vpc-id': IMPORTED_VPC_ID } });
  });
});
