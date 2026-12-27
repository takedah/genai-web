import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { BUNDLING_STACKS, DISABLE_ASSET_STAGING_CONTEXT } from 'aws-cdk-lib/cx-api';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createStacks } from '../lib/create-stacks';
import { type StackInput, stackInputSchema } from '../lib/stack-input';
import { IMPORTED_VPC_ID, importedVpcContext } from './helpers/imported-vpc';

// Lambda のバンドルと Docker アセットのステージングはテストでは不要なので止める
// （テンプレートの構造だけを見る）
const appContext = {
  [BUNDLING_STACKS]: [],
  [DISABLE_ASSET_STAGING_CONTEXT]: true,
};

const baseInput = {
  account: '123456789012',
  region: 'ap-northeast-1',
  env: '',
  appEnv: 'test',
  closedNetworkDomainName: 'genai.example.internal',
  closedNetworkCertificateArn:
    'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
};

const buildStacks = (
  overrides: Record<string, unknown> = {},
  context: Record<string, unknown> = {},
) => {
  const app = new cdk.App({ context: { ...appContext, ...context } });
  const params: StackInput = stackInputSchema.parse({ ...baseInput, ...overrides });
  return { app, ...createStacks(app, params) };
};

// API Gateway のリソースポリシーが許可している VPC エンドポイントを、
// 親スタックとネストスタック（チーム管理 API）の両方から集める。
// 親スタックだけを見ると TeamAccessControl 側の API を見落とす。
const collectApiSourceVpce = (stack: cdk.Stack): unknown[][] => {
  const stacks: cdk.Stack[] = [
    stack,
    ...(stack.node.findAll().filter((c) => c instanceof cdk.NestedStack) as cdk.NestedStack[]),
  ];

  return stacks.flatMap((s) =>
    (
      Object.values(Template.fromStack(s).findResources('AWS::ApiGateway::RestApi')) as {
        Properties: {
          Policy?: {
            Statement?: { Condition?: { StringEquals?: { 'aws:SourceVpce'?: unknown[] } } }[];
          };
        };
      }[]
    ).map((api) => api.Properties.Policy?.Statement?.[0]?.Condition?.StringEquals?.[
      'aws:SourceVpce'
    ] ?? []),
  );
};

// CDK / サードパーティ構成が内部で作る関数（カスタムリソースのハンドラ等）は対象外にする
const isAppFunction = (logicalId: string) =>
  !/CustomResource|Custom::|LogRetention|NodejsBuild/i.test(logicalId);

// construct 単位のテストでは拾えない「組み合わせて synth すると壊れる」を検知するための
// スモークテスト。upstream 追従で construct 間の受け渡しが変わったときに気づけるようにする。
describe('createStacks (synth smoke test)', () => {
  test('既定のパラメータで全スタックが synth できる', () => {
    const { closedNetworkStack, generativeAiUseCasesStack, guardrail } = buildStacks();

    expect(() => Template.fromStack(closedNetworkStack)).not.toThrow();
    expect(() => Template.fromStack(generativeAiUseCasesStack)).not.toThrow();
    // guardrailEnabled のデフォルトは false
    expect(guardrail).toBeNull();
  });

  test('guardrailEnabled でガードレールスタックも synth できる', () => {
    const { guardrail } = buildStacks({ guardrailEnabled: true });

    expect(guardrail).not.toBeNull();
    expect(() => Template.fromStack(guardrail!)).not.toThrow();
  });

  test('既存の Private Hosted Zone を指定してもスタック全体が synth できる', () => {
    const { closedNetworkStack, generativeAiUseCasesStack } = buildStacks({
      closedNetworkPrivateHostedZoneId: 'Z0123456789ABCDEFGHIJ',
    });

    const closedNetworkTemplate = Template.fromStack(closedNetworkStack);
    // ゾーンは新規作成されない
    closedNetworkTemplate.resourceCountIs('AWS::Route53::HostedZone', 0);

    // ALB の A レコードは指定した既存ゾーンに作られる
    Template.fromStack(generativeAiUseCasesStack).hasResourceProperties('AWS::Route53::RecordSet', {
      Type: 'A',
      Name: 'genai.example.internal.',
      HostedZoneId: 'Z0123456789ABCDEFGHIJ',
    });
  });

  test('env サフィックスがスタック名に反映される', () => {
    const { closedNetworkStack, generativeAiUseCasesStack } = buildStacks({
      env: '-selfHostingDev',
    });

    expect(closedNetworkStack.stackName).toBe('ClosedNetworkStack-selfHostingDev');
    expect(generativeAiUseCasesStack.stackName).toBe('GenerativeAiUseCasesStack-selfHostingDev');
  });

  test('アプリスタックは閉域ネットワークスタックに依存する', () => {
    const { closedNetworkStack, generativeAiUseCasesStack } = buildStacks();

    // 依存が外れると VPC 未作成のままアプリスタックがデプロイされうる
    expect(generativeAiUseCasesStack.dependencies).toContain(closedNetworkStack);
  });

  test('閉域方針どおり、インターネット向けリソースが生成されない', () => {
    const { closedNetworkStack, generativeAiUseCasesStack } = buildStacks();

    for (const stack of [closedNetworkStack, generativeAiUseCasesStack]) {
      const template = Template.fromStack(stack);
      // CloudFront / WAF / インターネットゲートウェイ / NAT は閉域構成では使わない
      template.resourceCountIs('AWS::CloudFront::Distribution', 0);
      template.resourceCountIs('AWS::WAFv2::WebACL', 0);
      template.resourceCountIs('AWS::EC2::InternetGateway', 0);
      template.resourceCountIs('AWS::EC2::NatGateway', 0);
    }
  });

  test('既定では API のリソースポリシーがアプリ VPC のエンドポイントのみを許可する', () => {
    const { generativeAiUseCasesStack } = buildStacks();

    const policies = collectApiSourceVpce(generativeAiUseCasesStack);
    // メイン API とチーム管理 API（ネストスタック）の 2 つ
    expect(policies).toHaveLength(2);
    for (const allowed of policies) {
      expect(allowed).toHaveLength(1);
    }
  });

  test('closedNetworkAdditionalApiGatewayVpcEndpointIds が両方の API のリソースポリシーに追加される', () => {
    // 共有リソース VPC 側の execute-api エンドポイント経由でも Private API を呼べるようにする。
    // 反映されないとブラウザからのリクエストが 403 になる。
    const { generativeAiUseCasesStack } = buildStacks({
      closedNetworkAdditionalApiGatewayVpcEndpointIds: [
        'vpce-0123456789abcdef0',
        'vpce-abcdef0123456789a',
      ],
    });

    const policies = collectApiSourceVpce(generativeAiUseCasesStack);
    expect(policies).toHaveLength(2);
    for (const allowed of policies) {
      // アプリ VPC のエンドポイント + 追加 2 件
      expect(allowed).toHaveLength(3);
      expect(allowed).toContain('vpce-0123456789abcdef0');
      expect(allowed).toContain('vpce-abcdef0123456789a');
    }
  });

  test('全 Lambda が VPC 内（PRIVATE_ISOLATED 相当）に配置される', () => {
    const { generativeAiUseCasesStack } = buildStacks();

    const template = Template.fromStack(generativeAiUseCasesStack);
    const functions = Object.entries(template.findResources('AWS::Lambda::Function')) as [
      string,
      { Properties: { VpcConfig?: unknown } },
    ][];

    const appFunctions = functions.filter(([logicalId]) => isAppFunction(logicalId));

    // 除外パターンが効きすぎてテストが骨抜きにならないよう、検査対象数の下限を置く
    expect(appFunctions.length).toBeGreaterThan(15);

    const withoutVpc = appFunctions
      .filter(([, fn]) => fn.Properties.VpcConfig === undefined)
      .map(([logicalId]) => logicalId);

    expect(withoutVpc).toEqual([]);
  });
});

describe('createStacks 既存 VPC のインポート', () => {
  const SUBNET_1A = 'subnet-0000000000000001a';
  const SUBNET_1A_2 = 'subnet-0000000000000002a';
  const SUBNET_1C = 'subnet-0000000000000001c';

  const importInput = {
    closedNetworkVpcId: IMPORTED_VPC_ID,
    closedNetworkSubnetIds: [SUBNET_1A, SUBNET_1A_2, SUBNET_1C],
  };
  const vpcContext = importedVpcContext({
    // どのコンストラクトも、指定していない Isolated サブネットを使ってはいけない
    Isolated: [
      { id: 'subnet-0000000000000011a', az: 'ap-northeast-1a' },
      { id: 'subnet-0000000000000011c', az: 'ap-northeast-1c' },
    ],
    Private: [
      { id: SUBNET_1A, az: 'ap-northeast-1a' },
      { id: SUBNET_1A_2, az: 'ap-northeast-1a' },
      { id: SUBNET_1C, az: 'ap-northeast-1c' },
    ],
  });

  // LoggingStack は CDK CLI が設定する環境変数からデプロイ先を決めるため、テストでも設定する
  const stubCdkDefaultEnv = () => {
    vi.stubEnv('CDK_DEFAULT_ACCOUNT', baseInput.account);
    vi.stubEnv('CDK_DEFAULT_REGION', baseInput.region);
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('指定したサブネットが Lambda・ALB・Fargate のすべてに伝播する', () => {
    stubCdkDefaultEnv();
    // Lambda を作成するコンストラクトがすべて含まれるよう、条件付きの機能も有効にする
    const { app, generativeAiUseCasesStack } = buildStacks(
      {
        ...importInput,
        emailMfaRequired: true,
        customEmailSender: {
          sesIdentityName: 'example.go.jp',
          fromAddress: 'noreply@example.go.jp',
        },
        destination: { accountId: '210987654321', endpointUrl: 'https://logs.example.internal' },
      },
      vpcContext,
    );

    // ネストスタック（チーム管理）と LoggingStack も対象に含める
    const stacks = app.node.findAll().filter((c): c is cdk.Stack => c instanceof cdk.Stack);
    const lambdaSubnets = stacks.flatMap((stack) =>
      Object.entries(Template.fromStack(stack).findResources('AWS::Lambda::Function'))
        // アプリの Lambda は、VPC の設定そのものが無い場合も検知できるように必ず含める
        .filter(([id, fn]) => isAppFunction(id) || fn.Properties.VpcConfig !== undefined)
        .map(([logicalId, fn]) => ({ logicalId, subnetIds: fn.Properties.VpcConfig?.SubnetIds })),
    );
    for (const prefix of [
      'API',
      'Auth',
      'PasswordResetApi',
      'Transcribe',
      'TeamAccess',
      'Logging',
    ]) {
      expect(
        lambdaSubnets.filter(({ logicalId }) => logicalId.startsWith(prefix)),
        `${prefix} の Lambda が検査対象に含まれていない`,
      ).not.toHaveLength(0);
    }
    for (const { logicalId, subnetIds } of lambdaSubnets) {
      expect({ logicalId, subnetIds }).toEqual({
        logicalId,
        subnetIds: [SUBNET_1A, SUBNET_1A_2, SUBNET_1C],
      });
    }

    const template = Template.fromStack(generativeAiUseCasesStack);
    template.hasResourceProperties('AWS::ECS::Service', {
      NetworkConfiguration: {
        AwsvpcConfiguration: { Subnets: [SUBNET_1A, SUBNET_1A_2, SUBNET_1C] },
      },
    });
    // ALB には同じ AZ のサブネットを複数指定できない
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
      Subnets: [SUBNET_1A, SUBNET_1C],
    });
  });

  test('既設の execute-api エンドポイントが両方の API のリソースポリシーに設定される', () => {
    const { closedNetworkStack, generativeAiUseCasesStack } = buildStacks(
      {
        ...importInput,
        closedNetworkExistingApiGatewayVpcEndpointId: 'vpce-0123456789abcdef0',
        closedNetworkAdditionalApiGatewayVpcEndpointIds: ['vpce-abcdef0123456789a'],
      },
      vpcContext,
    );

    expect(() => Template.fromStack(closedNetworkStack)).not.toThrow();
    expect(collectApiSourceVpce(generativeAiUseCasesStack)).toEqual([
      ['vpce-0123456789abcdef0', 'vpce-abcdef0123456789a'],
      ['vpce-0123456789abcdef0', 'vpce-abcdef0123456789a'],
    ]);
    Template.fromStack(generativeAiUseCasesStack).hasResourceProperties(
      'AWS::ApiGateway::RestApi',
      {
        EndpointConfiguration: {
          Types: ['PRIVATE'],
          VpcEndpointIds: ['vpce-0123456789abcdef0'],
        },
      },
    );
  });

  test('VPC の Lookup が完了していない初回 synth でも、全スタックが synth できる', () => {
    const { app } = buildStacks({
      ...importInput,
      closedNetworkVpcEndpointAzs: ['ap-northeast-1a'],
      closedNetworkCreateResolverEndpoint: true,
    });

    const missing = app.synth().manifest.missing ?? [];
    expect(missing.map((m) => m.provider)).toContain('vpc-provider');
  });
});
