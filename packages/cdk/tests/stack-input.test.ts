import { DEFAULT_PASSWORD_POLICY } from '@genai-web/common';
import { describe, expect, test } from 'vitest';
import { resolveStackInput, stackInputSchema } from '../lib/stack-input';

const baseParams = {
  account: '123456789012',
  region: 'ap-northeast-1',
  env: '-test',
  appEnv: 'test',
  allowedSignUpEmailDomains: null,
  closedNetworkDomainName: 'test.internal',
  closedNetworkCertificateArn:
    'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
};

describe('StackInput databaseRemovalPolicy', () => {
  test('accepts DESTROY value', () => {
    const input = {
      ...baseParams,
      databaseRemovalPolicy: 'DESTROY',
    };
    const result = stackInputSchema.parse(input);
    expect(result.databaseRemovalPolicy).toBe('DESTROY');
  });

  test('accepts RETAIN value', () => {
    const input = {
      ...baseParams,
      databaseRemovalPolicy: 'RETAIN',
    };
    const result = stackInputSchema.parse(input);
    expect(result.databaseRemovalPolicy).toBe('RETAIN');
  });

  test('rejects invalid value', () => {
    const input = {
      ...baseParams,
      databaseRemovalPolicy: 'DELETE',
    };
    expect(() => stackInputSchema.parse(input)).toThrow();
  });

  test('applies default DESTROY when not specified', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.databaseRemovalPolicy).toBe('DESTROY');
  });
});

describe('StackInput appEnv', () => {
  test('accepts characters allowed by both Secrets Manager and KMS alias names', () => {
    const result = stackInputSchema.parse({ ...baseParams, appEnv: 'gss-prd_1/2' });
    expect(result.appEnv).toBe('gss-prd_1/2');
  });

  test.each(['dev+1', 'dev=1', 'dev@1', 'dev.1'])(
    'rejects appEnv containing KMS-alias-incompatible character (%s)',
    (appEnv) => {
      expect(() => stackInputSchema.parse({ ...baseParams, appEnv })).toThrow();
    },
  );

  test('rejects empty appEnv', () => {
    expect(() => stackInputSchema.parse({ ...baseParams, appEnv: '' })).toThrow();
  });
});

describe('StackInput passwordPolicy', () => {
  test('applies current default password policy when omitted', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.passwordPolicy).toEqual(DEFAULT_PASSWORD_POLICY);
  });

  test('merges partial password policy overrides with defaults', () => {
    const result = stackInputSchema.parse({
      ...baseParams,
      passwordPolicy: {
        minLength: 12,
        requireSymbols: false,
      },
    });

    expect(result.passwordPolicy).toEqual({
      ...DEFAULT_PASSWORD_POLICY,
      minLength: 12,
      requireSymbols: false,
    });
  });

  test('rejects too short password policy minLength', () => {
    expect(() =>
      stackInputSchema.parse({
        ...baseParams,
        passwordPolicy: {
          minLength: 5,
        },
      }),
    ).toThrow();
  });
});

describe('StackInput Closed Network validation', () => {
  const baseParams = {
    account: '123456789012',
    region: 'ap-northeast-1',
    env: '-test',
    appEnv: 'test',
    allowedSignUpEmailDomains: null,
  };

  test('rejects missing closedNetworkDomainName', () => {
    const input = {
      ...baseParams,
      closedNetworkCertificateArn:
        'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
    };
    expect(() => stackInputSchema.parse(input)).toThrow();
  });

  test('rejects missing closedNetworkCertificateArn', () => {
    const input = {
      ...baseParams,
      closedNetworkDomainName: 'test.internal',
    };
    expect(() => stackInputSchema.parse(input)).toThrow();
  });

  test('accepts valid closed network params', () => {
    const input = {
      ...baseParams,
      closedNetworkDomainName: 'test.internal',
      closedNetworkCertificateArn:
        'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
    };
    const result = stackInputSchema.parse(input);
    expect(result.closedNetworkDomainName).toBe('test.internal');
    expect(result.closedNetworkCertificateArn).toBe(
      'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
    );
    expect(result.closedNetworkVpcCidr).toBe('10.1.0.0/16');
  });

  test('accepts custom closedNetworkVpcCidr', () => {
    const input = {
      ...baseParams,
      closedNetworkVpcCidr: '10.42.0.0/16',
      closedNetworkDomainName: 'test.internal',
      closedNetworkCertificateArn:
        'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
    };
    const result = stackInputSchema.parse(input);
    expect(result.closedNetworkVpcCidr).toBe('10.42.0.0/16');
  });

  test('accepts existing privateHostedZoneId', () => {
    const input = {
      ...baseParams,
      closedNetworkDomainName: 'test.internal',
      closedNetworkCertificateArn:
        'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
      closedNetworkPrivateHostedZoneId: 'Z1234567890ABC',
    };
    const result = stackInputSchema.parse(input);
    expect(result.closedNetworkPrivateHostedZoneId).toBe('Z1234567890ABC');
  });
});

describe('StackInput closedNetworkAllowedClientCidrs', () => {
  const baseParams = {
    account: '123456789012',
    region: 'ap-northeast-1',
    env: '-test',
    appEnv: 'test',
    allowedSignUpEmailDomains: null,
    closedNetworkDomainName: 'test.internal',
    closedNetworkCertificateArn:
      'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
  };

  test('デフォルトは空配列（VPC 内からのみアクセス可能）', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.closedNetworkAllowedClientCidrs).toEqual([]);
  });

  test('IPv4 CIDR のリストを受け付ける', () => {
    const input = {
      ...baseParams,
      closedNetworkAllowedClientCidrs: ['172.16.0.0/12', '192.168.10.0/24'],
    };
    const result = stackInputSchema.parse(input);
    expect(result.closedNetworkAllowedClientCidrs).toEqual(['172.16.0.0/12', '192.168.10.0/24']);
  });

  test('CIDR 表記でない値は拒否する', () => {
    const input = {
      ...baseParams,
      closedNetworkAllowedClientCidrs: ['172.16.0.0'], // プレフィックス長がない
    };
    expect(() => stackInputSchema.parse(input)).toThrow();
  });
});

describe('StackInput closedNetworkAdditionalApiGatewayVpcEndpointIds', () => {
  const baseParams = {
    account: '123456789012',
    region: 'ap-northeast-1',
    env: '-test',
    appEnv: 'test',
    allowedSignUpEmailDomains: null,
    closedNetworkDomainName: 'test.internal',
    closedNetworkCertificateArn:
      'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
  };

  test('デフォルトは空配列（アプリ VPC のエンドポイントのみ許可）', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.closedNetworkAdditionalApiGatewayVpcEndpointIds).toEqual([]);
  });

  test('VPC エンドポイント ID のリストを受け付ける', () => {
    const result = stackInputSchema.parse({
      ...baseParams,
      closedNetworkAdditionalApiGatewayVpcEndpointIds: ['vpce-0123456789abcdef0', 'vpce-abcdef01'],
    });
    expect(result.closedNetworkAdditionalApiGatewayVpcEndpointIds).toEqual([
      'vpce-0123456789abcdef0',
      'vpce-abcdef01',
    ]);
  });

  test('vpce- 形式でない値は拒否する', () => {
    expect(() =>
      stackInputSchema.parse({
        ...baseParams,
        closedNetworkAdditionalApiGatewayVpcEndpointIds: ['vpc-0123456789abcdef0'],
      }),
    ).toThrow();
  });
});

describe('StackInput 既存 VPC のインポートと VPC エンドポイントの制御', () => {
  const VPC_ID = 'vpc-0123456789abcdef0';
  const SUBNET_IDS = ['subnet-0123456789abcdef0', 'subnet-abcdef01'];
  const VPC_ENDPOINT_ID = 'vpce-0123456789abcdef0';

  // どのパラメータのエラーかまで確かめ、別の理由で落ちて通ってしまうテストを防ぐ
  const errorPaths = (overrides: Record<string, unknown>) => {
    const result = stackInputSchema.safeParse({ ...baseParams, ...overrides });
    return (result.error?.issues ?? []).map((issue) => issue.path[0]);
  };

  test('省略した場合は従来どおり VPC を新規作成する既定値になる', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.closedNetworkVpcId).toBeUndefined();
    expect(result.closedNetworkSubnetIds).toBeUndefined();
    expect(result.closedNetworkVpcEndpointAzs).toBeUndefined();
    expect(result.closedNetworkAdditionalVpcEndpoints).toEqual([]);
    expect(result.closedNetworkExcludedVpcEndpoints).toEqual([]);
    expect(result.closedNetworkExcludedGatewayVpcEndpoints).toEqual([]);
    expect(result.closedNetworkExistingApiGatewayVpcEndpointId).toBeUndefined();
    expect(result.closedNetworkCreateResolverEndpoint).toBe(false);
    expect(result.closedNetworkResolverAllowedCidrs).toEqual([]);
  });

  test('すべてのパラメータを組み合わせて指定できる', () => {
    const input = {
      closedNetworkVpcId: VPC_ID,
      closedNetworkSubnetIds: SUBNET_IDS,
      closedNetworkVpcEndpointAzs: ['ap-northeast-1a'],
      closedNetworkAdditionalVpcEndpoints: ['Ses', 'SageMakerRuntime'],
      closedNetworkExcludedVpcEndpoints: ['ApiGateway', 'CloudWatchLogs', 'Sts', 'S3'],
      closedNetworkExcludedGatewayVpcEndpoints: ['S3', 'DynamoDb'],
      closedNetworkExistingApiGatewayVpcEndpointId: VPC_ENDPOINT_ID,
      closedNetworkCreateResolverEndpoint: true,
      closedNetworkResolverAllowedCidrs: ['10.0.0.53/32'],
    };
    expect(stackInputSchema.parse({ ...baseParams, ...input })).toMatchObject(input);
  });

  test('VPC の新規作成時にも使えるパラメータは closedNetworkVpcId なしで指定できる', () => {
    expect(
      errorPaths({
        closedNetworkVpcEndpointAzs: ['ap-northeast-1a'],
        closedNetworkAdditionalVpcEndpoints: ['Ses'],
        closedNetworkCreateResolverEndpoint: true,
        closedNetworkResolverAllowedCidrs: ['10.0.0.53/32'],
      }),
    ).toEqual([]);
  });

  test.each([
    ['closedNetworkVpcId', 'subnet-0123456789abcdef0'],
    ['closedNetworkVpcId', 'vpc-XYZ'],
    ['closedNetworkVpcEndpointAzs', []],
    ['closedNetworkVpcEndpointAzs', ['  ']],
    ['closedNetworkAdditionalVpcEndpoints', ['Unknown']],
    ['closedNetworkResolverAllowedCidrs', ['10.0.0.53']],
    ['closedNetworkResolverAllowedCidrs', ['999.10.0.0/16']],
    ['closedNetworkResolverAllowedCidrs', ['10.0.0.0/33']],
    ['closedNetworkAllowedClientCidrs', ['172.16.0.256/32']],
    ['closedNetworkCreateResolverEndpoint', 'true'],
  ])('%s に不正な値 %j を指定するとエラーになる', (name, value) => {
    expect(errorPaths({ [name]: value })).toEqual([name]);
  });

  test.each([
    ['closedNetworkSubnetIds', ['subnet-0123456789abcdef0']],
    ['closedNetworkSubnetIds', ['subnet-0123456789abcdef0', 'vpc-0123456789abcdef0']],
    ['closedNetworkSubnetIds', ['subnet-0123456789abcdef0', 'subnet-0123456789abcdef0']],
    ['closedNetworkExcludedVpcEndpoints', ['DynamoDb']],
    ['closedNetworkExcludedGatewayVpcEndpoints', ['Lambda']],
    ['closedNetworkExistingApiGatewayVpcEndpointId', 'vpc-0123456789abcdef0'],
  ])('既存 VPC の指定があっても、%s に不正な値 %j を指定するとエラーになる', (name, value) => {
    expect(errorPaths({ closedNetworkVpcId: VPC_ID, [name]: value })).toEqual([name]);
  });

  test.each([
    ['closedNetworkSubnetIds', SUBNET_IDS],
    ['closedNetworkExcludedVpcEndpoints', ['Sts']],
    ['closedNetworkExcludedGatewayVpcEndpoints', ['S3']],
    ['closedNetworkExistingApiGatewayVpcEndpointId', VPC_ENDPOINT_ID],
  ])('%s は closedNetworkVpcId なしではエラーになる', (name, value) => {
    expect(errorPaths({ [name]: value })).toEqual([name]);
    expect(errorPaths({ closedNetworkVpcId: VPC_ID, [name]: value })).toEqual([]);
  });

  test('closedNetworkSubnetIds は 16 件まで指定できる', () => {
    // Lambda と ECS サービスに指定できるサブネット数の上限
    const subnetIds = (count: number) =>
      Array.from({ length: count }, (_, i) => `subnet-${String(i).padStart(17, '0')}`);

    expect(
      errorPaths({ closedNetworkVpcId: VPC_ID, closedNetworkSubnetIds: subnetIds(16) }),
    ).toEqual([]);
    expect(
      errorPaths({ closedNetworkVpcId: VPC_ID, closedNetworkSubnetIds: subnetIds(17) }),
    ).toEqual(['closedNetworkSubnetIds']);
  });

  test('追加と除外に同じエンドポイントを指定するとエラーになる', () => {
    expect(
      errorPaths({
        closedNetworkVpcId: VPC_ID,
        closedNetworkAdditionalVpcEndpoints: ['Ses', 'SageMakerRuntime'],
        closedNetworkExcludedVpcEndpoints: ['Ses'],
      }),
    ).toEqual(['closedNetworkAdditionalVpcEndpoints']);
  });

  test('ApiGateway を除外する場合は、既設のエンドポイント ID が必須になる', () => {
    const input = {
      closedNetworkVpcId: VPC_ID,
      closedNetworkExcludedVpcEndpoints: ['ApiGateway'],
    };
    expect(errorPaths(input)).toEqual(['closedNetworkExistingApiGatewayVpcEndpointId']);
    expect(
      errorPaths({ ...input, closedNetworkExistingApiGatewayVpcEndpointId: VPC_ENDPOINT_ID }),
    ).toEqual([]);
  });

  test('既設の execute-api エンドポイントを使う場合、ApiGateway の追加はエラーになる', () => {
    expect(
      errorPaths({
        closedNetworkVpcId: VPC_ID,
        closedNetworkExistingApiGatewayVpcEndpointId: VPC_ENDPOINT_ID,
        closedNetworkAdditionalVpcEndpoints: ['ApiGateway'],
      }),
    ).toEqual(['closedNetworkAdditionalVpcEndpoints']);
  });
});

describe('resolveStackInput', () => {
  const VPC_ID = 'vpc-0123456789abcdef0';
  // account は Context ではなく、CDK CLI が設定する環境変数か環境別パラメータで指定する
  const { account: _account, ...baseContext } = baseParams;

  test('Context と環境別パラメータに分けて指定した組み合わせを、マージしてから検証する', () => {
    // CLI の --context で渡した値は文字列になる
    const context = { ...baseContext, closedNetworkExcludedVpcEndpoints: '["Sts"]' };

    const result = resolveStackInput(context, { '-test': { closedNetworkVpcId: VPC_ID } });
    expect(result.closedNetworkVpcId).toBe(VPC_ID);
    expect(result.closedNetworkExcludedVpcEndpoints).toEqual(['Sts']);

    // マージしても組み合わせが揃わない場合はエラーになる
    expect(() => resolveStackInput(context, { '-test': {} })).toThrow(
      /closedNetworkVpcId is required/,
    );
  });

  test('環境別パラメータを Context より優先し、どちらにも無い値は既定値になる', () => {
    const result = resolveStackInput(
      { ...baseContext, closedNetworkVpcCidr: '10.2.0.0/16', modelRegion: 'us-east-1' },
      {
        '-test': { closedNetworkVpcCidr: '10.3.0.0/16' },
        '-other': { closedNetworkVpcCidr: '10.4.0.0/16' },
      },
    );
    expect(result.closedNetworkVpcCidr).toBe('10.3.0.0/16');
    expect(result.modelRegion).toBe('us-east-1');
    expect(result.logLevel).toBe('INFO');
  });

  test('appEnv がどちらにも無い場合はエラーになる', () => {
    // appEnv が空のまま通ると、チーム管理 Lambda がアカウント内の全シークレットに書き込めてしまう
    // （team-access-control.ts の後方互換用の IAM ポリシーが使われるため）
    const { appEnv, ...contextWithoutAppEnv } = baseContext;
    const deployEnvs = { '-test': { appEnv } };

    expect(resolveStackInput(contextWithoutAppEnv, deployEnvs).appEnv).toBe(appEnv);
    expect(resolveStackInput(baseContext, {}).appEnv).toBe(appEnv);

    expect(() => resolveStackInput(contextWithoutAppEnv, { '-test': {} })).toThrow(/appEnv must/);
    // env の打ち間違いで環境別パラメータが選ばれない場合
    expect(() =>
      resolveStackInput({ ...contextWithoutAppEnv, env: '-tset' }, deployEnvs),
    ).toThrow(/appEnv must/);
  });

  test('env を省略した場合は、空文字列の env として扱う', () => {
    const { env: _env, ...contextWithoutEnv } = baseContext;
    const result = resolveStackInput(contextWithoutEnv, {
      '': { closedNetworkVpcCidr: '10.5.0.0/16' },
    });
    expect(result.env).toBe('');
    expect(result.closedNetworkVpcCidr).toBe('10.5.0.0/16');
  });

  test('env に対応する環境別パラメータが無い場合は Context だけを使う', () => {
    const result = resolveStackInput(
      { ...baseContext, env: '', closedNetworkVpcCidr: '10.2.0.0/16' },
      { '-test': { closedNetworkVpcCidr: '10.3.0.0/16' } },
    );
    expect(result.closedNetworkVpcCidr).toBe('10.2.0.0/16');
  });
});

describe('StackInput exAppInvokableHostnames', () => {
  test('defaults to [] (deny-all) when omitted', () => {
    const result = stackInputSchema.parse(baseParams);
    expect(result.exAppInvokableHostnames).toEqual([]);
  });

  test.each([
    ['*'],
    ['api.allowed.example'],
    ['*.allowed.example'],
    [{ regex: 'api\\.allowed\\.example' }],
    [{ regex: 'API\\.Allowed\\.Example' }],
    ['api.allowed.example', { regex: '(?:a|b)\\.allowed\\.example' }],
    ['xn--r8jz45g.jp'],
    ['[2001:db8::1]'],
  ])('accepts valid allowlist entry set %j', (...entries) => {
    const result = stackInputSchema.parse({ ...baseParams, exAppInvokableHostnames: entries });
    expect(result.exAppInvokableHostnames).toEqual(entries);
  });

  test.each([
    [['*.']],
    [['*..']],
    [['.']],
    [['   ']],
    [[{ regex: '(' }]],
    [[{ regex: 'a)|(.*' }]],
    [['https://api.allowed.example']],
    [['api.allowed.example/v1']],
    [['api.allowed.example:443']],
    [['api.*.allowed.example']],
    [['*allowed.example']],
    [['例え.jp']],
    [['2001:db8::1']],
    [['.example.com']],
    [['*..example.com']],
    [['*.203.0.113.10']],
    [['*.[2001:db8::1]']],
    [['8.8.8']],
    [['0x08080808']],
    [['010.8.8.8']],
    [['*.8.8.8']],
    [['[2001:4860:4860:0:0::8888]']],
    [['[::ffff:8.8.8.8]']],
    [['api.allowed.example', 'https://chat.allowed.example']],
    [['*', { regex: '(' }]],
  ])('rejects degenerate/invalid entry set %j at synth (FR-011)', (entries) => {
    expect(() =>
      stackInputSchema.parse({ ...baseParams, exAppInvokableHostnames: entries }),
    ).toThrow();
  });

  describe('DNS length limits', () => {
    const labelOf = (length: number) => 'a'.repeat(length);
    const hostnameOf253 = [labelOf(63), labelOf(63), labelOf(63), labelOf(61)].join('.');
    const hostnameOf254 = [labelOf(63), labelOf(63), labelOf(63), labelOf(62)].join('.');

    test('the boundary hostnames are 253 and 254 characters long', () => {
      expect(hostnameOf253).toHaveLength(253);
      expect(hostnameOf254).toHaveLength(254);
    });

    test.each([
      ['a 253-character hostname', hostnameOf253],
      ['a 63-character label', `${labelOf(63)}.example`],
      ['a suffix with a 63-character label', `*.${labelOf(63)}.example`],
      [
        'a 251-character suffix, which a 253-character hostname can match',
        `*.${[labelOf(63), labelOf(63), labelOf(63), labelOf(59)].join('.')}`,
      ],
    ])('accepts %s', (_label, entry) => {
      const result = stackInputSchema.parse({ ...baseParams, exAppInvokableHostnames: [entry] });
      expect(result.exAppInvokableHostnames).toEqual([entry]);
    });

    test.each([
      ['a 254-character hostname', hostnameOf254],
      ['a 64-character label', `${labelOf(64)}.example`],
      ['a suffix with a 64-character label', `*.${labelOf(64)}.example`],
      [
        'a 252-character suffix, which only hostnames over 253 characters can match',
        `*.${[labelOf(63), labelOf(63), labelOf(63), labelOf(60)].join('.')}`,
      ],
    ])('rejects %s at synth', (_label, entry) => {
      expect(() =>
        stackInputSchema.parse({ ...baseParams, exAppInvokableHostnames: [entry] }),
      ).toThrow(/Invalid exAppInvokableHostnames host pattern/);
    });
  });
});
