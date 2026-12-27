import { passwordPolicyInputSchema } from '@genai-web/common';
import { z } from 'zod';
import { parseAllowlistEntry } from '../lambda/utils/exAppAllowlist';
import {
  GATEWAY_VPC_ENDPOINT_NAMES,
  INTERFACE_VPC_ENDPOINT_NAMES,
} from './construct/closedNetwork/vpc-endpoint-names';

/**
 * CDKコンテキストから渡される文字列値を適切な型に変換する
 * JSON.parseを試行し、成功すればその結果を返す
 * 失敗した場合は元の値をそのまま返す
 */
const parseContextValue = (value: unknown): unknown => {
  // すでに文字列でない場合はそのまま返す（env-parametersから来た値）
  if (typeof value !== 'string') {
    return value;
  }

  // 空文字列はそのまま返す
  if (value === '') {
    return value;
  }

  // JSON parseを試行
  try {
    return JSON.parse(value);
  } catch {
    // parseに失敗した場合は元の文字列のまま返す
    return value;
  }
};

/**
 * オブジェクトの全プロパティに対してparseContextValueを再帰的に適用
 */
export const preprocessContextValues = (obj: Record<string, unknown>): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      // ネストされたオブジェクトの場合は再帰的に処理
      result[key] = preprocessContextValues(value as Record<string, unknown>);
    } else {
      result[key] = parseContextValue(value);
    }
  }

  return result;
};

export const govaiForHomepage = z.object({
  title: z.string(),
  teamId: z.literal('00000000-0000-0000-0000-000000000000'), // 共通チームIDのみ許可する。拡張時はここをstrng()に変更する。
  exAppId: z.string(),
  description: z.string(),
});

const ipv4CidrSchema = (parameterName: string) =>
  z.cidrv4(`${parameterName} must be IPv4 CIDR notation (e.g., 172.16.0.0/12)`);

const vpcEndpointIdSchema = (parameterName: string) =>
  z
    .string()
    .regex(
      /^vpce-[0-9a-f]{8,17}$/,
      `${parameterName} must be VPC endpoint IDs (e.g., vpce-0123456789abcdef0)`,
    );

// Common Validator
export const stackInputSchema = z
  .object({
    account: z.string().default(process.env.CDK_DEFAULT_ACCOUNT ?? ''),
    region: z.string().default(process.env.CDK_DEFAULT_REGION ?? 'ap-northeast-1'),
    env: z.string().default(''),
    appEnv: z
      .string()
      .regex(
        /^[a-zA-Z0-9/_-]+$/,
        'appEnv must contain only characters allowed by both Secrets Manager and KMS alias names, excluding "." (a-zA-Z0-9/_-), and must be non-empty',
      )
      .default(''),
    anonymousUsageTracking: z.boolean().default(true),
    logLevel: z.enum(['INFO', 'WARN', 'ERROR', 'DEBUG']).default('INFO'),

    // Auth
    selfSignUpEnabled: z.boolean().default(false),
    allowedSignUpEmailDomains: z.array(z.string()).nullable().default(null),
    customEmailSender: z
      .object({
        sesIdentityName: z
          .string()
          .min(1)
          .refine((val) => {
            if (val.includes('@')) {
              return z.string().email().safeParse(val).success;
            }
            return /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/.test(val);
          }, 'sesIdentityName must be a domain name (e.g., example.go.jp) or email address (e.g., admin@example.go.jp)'),
        fromAddress: z.string().email('fromAddress must be a valid email address'),
        sesConfigurationSetName: z
          .string()
          .regex(
            /^[a-zA-Z0-9_-]{1,64}$/,
            'sesConfigurationSetName must contain only alphanumeric characters, hyphens, and underscores (1-64 chars)',
          )
          .optional(),
      })
      .nullish(),
    emailMfaRequired: z.boolean().default(false),
    passwordPolicy: passwordPolicyInputSchema,
    reauthenticationIntervalDays: z.number().min(1).max(365).default(7),

    // Frontend
    hiddenUseCases: z
      .object({
        generate: z.boolean().optional(),
        translate: z.boolean().optional(),
        image: z.boolean().optional(),
        diagram: z.boolean().optional(),
      })
      .default({}),
    govais_for_homepage: z.array(govaiForHomepage).default([]),
    top_chat_system_prompt: z.string().default(''),
    top_chat_system_prompt_title: z.string().default(''),

    // API
    modelRegion: z.string().default('ap-northeast-1'),
    modelIds: z
      .array(z.string())
      .default([
        'jp.anthropic.claude-sonnet-4-6',
        'amazon.nova-lite-v1:0',
        'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
        'jp.anthropic.claude-sonnet-4-5-20250929-v1:0',
      ]),
    defaultModelId: z.string().default('jp.anthropic.claude-sonnet-4-6'),
    imageGenerationModelIds: z.array(z.string()).default(['amazon.nova-canvas-v1:0']),
    endpointNames: z.array(z.string()).default([]),
    crossAccountBedrockRoleArn: z.string().nullish(),
    // Guardrail
    guardrailEnabled: z.boolean().default(false),
    // Recently used AI apps (LandingPage section)
    recentlyUsedAppsEnabled: z.boolean().default(false),

    // Closed Network (always enabled in this fork)
    // 新規作成する VPC の CIDR。closedNetworkVpcId を指定した場合は使わない
    closedNetworkVpcCidr: z.string().default('10.1.0.0/16'),
    // インポートする既存 VPC の ID。未指定の場合は VPC を新規作成する
    closedNetworkVpcId: z
      .string()
      .regex(
        /^vpc-[0-9a-f]{8,17}$/,
        'closedNetworkVpcId must be a VPC ID (e.g., vpc-0123456789abcdef0)',
      )
      .nullish(),
    // 既存 VPC の中でリソースを配置するサブネット。未指定の場合は、CDK が Isolated に分類したサブネットを使う。
    // TGW などへのデフォルトルートがあるサブネットは Isolated に分類されないことがあるため、指定を推奨する
    closedNetworkSubnetIds: z
      .array(
        z
          .string()
          .regex(
            /^subnet-[0-9a-f]{8,17}$/,
            'closedNetworkSubnetIds must be subnet IDs (e.g., subnet-0123456789abcdef0)',
          ),
      )
      .min(2, 'closedNetworkSubnetIds requires at least 2 subnets')
      // Lambda と ECS サービスに指定できるサブネット数の上限
      .max(16, 'closedNetworkSubnetIds accepts at most 16 subnets')
      .nullish(),
    // Interface 型 VPC エンドポイントを作成する AZ。未指定の場合は対象サブネットの全 AZ
    closedNetworkVpcEndpointAzs: z
      .array(z.string().trim().min(1))
      .min(1, 'closedNetworkVpcEndpointAzs requires at least 1 availability zone')
      .nullish(),
    // 機能設定上は不要でも作成する Interface 型 VPC エンドポイント（他ワークロード用など）
    closedNetworkAdditionalVpcEndpoints: z.array(z.enum(INTERFACE_VPC_ENDPOINT_NAMES)).default([]),
    // 既存 VPC に既設のため作成しない VPC エンドポイント
    closedNetworkExcludedVpcEndpoints: z.array(z.enum(INTERFACE_VPC_ENDPOINT_NAMES)).default([]),
    closedNetworkExcludedGatewayVpcEndpoints: z
      .array(z.enum(GATEWAY_VPC_ENDPOINT_NAMES))
      .default([]),
    // 既存 VPC に既設の execute-api エンドポイントの ID。指定すると新規作成せずにこれを使う
    closedNetworkExistingApiGatewayVpcEndpointId: vpcEndpointIdSchema(
      'closedNetworkExistingApiGatewayVpcEndpointId',
    ).nullish(),
    // Route 53 Resolver のインバウンドエンドポイントをアプリ VPC に作成する
    closedNetworkCreateResolverEndpoint: z.boolean().default(false),
    // インバウンドエンドポイントへの問い合わせを追加で許可する、オンプレミスの DNS サーバーなどの CIDR。
    // VPC CIDR と closedNetworkAllowedClientCidrs は指定しなくても許可される
    closedNetworkResolverAllowedCidrs: z
      .array(ipv4CidrSchema('closedNetworkResolverAllowedCidrs'))
      .default([]),
    // 専用線/VPN 越しにアクセスしてくる利用者端末側（オンプレミス）の CIDR リスト。
    // VPC エンドポイント共通 SG と ALB の SG の許可対象に追加される。
    // ブラウザは Cognito・API Gateway・Lambda・S3（署名付き URL）を VPC エンドポイント経由で
    // 直接呼び出すため、オンプレミスから利用する場合はここに端末側 CIDR の指定が必須。
    closedNetworkAllowedClientCidrs: z
      .array(ipv4CidrSchema('closedNetworkAllowedClientCidrs'))
      .default([]),
    closedNetworkDomainName: z.string().min(1, 'closedNetworkDomainName is required'),
    closedNetworkCertificateArn: z
      .string()
      .min(1, 'closedNetworkCertificateArn is required (must be in app region, NOT us-east-1)'),
    closedNetworkPrivateHostedZoneId: z.string().nullish(),
    // アプリ VPC 以外の execute-api VPC エンドポイント経由で Private API を呼ぶ場合に、
    // その VPC エンドポイント ID を追加で許可する。
    // オンプレミスの名前解決を共有リソース VPC の Route 53 インバウンドリゾルバーで行い、
    // かつ共有リソース VPC 側に execute-api エンドポイントを置く構成では、ブラウザからの
    // リクエストがそちらを通るため、指定しないと API Gateway のリソースポリシーで 403 になる。
    closedNetworkAdditionalApiGatewayVpcEndpointIds: z
      .array(vpcEndpointIdSchema('closedNetworkAdditionalApiGatewayVpcEndpointIds'))
      .default([]),

    // Dashboard
    dashboard: z.boolean().default(false),
    // Log
    destination: z // ログ収集システムのログ送信先
      .object({
        // AWSアカウントIDは先頭に0がつく可能性があるため、必ず文字列として扱う
        // coerce.string()でnumberも自動的にstringに変換
        accountId: z.coerce.string(),
        endpointUrl: z.string(),
      })
      .optional(), // 指定がない場合はログに関するスタックを作成しない
    logAccumulationBucketExpirationDays: z.number().default(30),
    DailyExportLambdaLogRetentionDays: z.number().default(30),
    // Cron式のhourパラメータは文字列型（coerce.string()でnumberも自動的にstringに変換）
    DailyExportEventHourUTC: z.coerce.string().default('17'), // 17:00 UTC = 02:00 JST
    TransferS3LogsHourUTC: z.coerce.string().default('18'), // 1 hour after Daily Export

    // Monitoring
    monitoring: z.boolean().default(true),
    slack: z
      .object({
        enabled: z.boolean().default(false),
        workspaceId: z.string().default(''),
        channelId: z.string().default(''),
      })
      .default({ enabled: false, workspaceId: '', channelId: '' }),
    monitoringCrossRegionSnsTopicExportName: z.string().default('MonitoringAlertsTopic'),

    // ExApp API Timeout Configuration
    exAppInvokeTimeoutSeconds: z.number().min(3).max(300).default(29),

    exAppInvokableHostnames: z
      .array(
        z.union([z.string().trim().min(1), z.object({ regex: z.string().trim().min(1) }).strict()]),
      )
      .default([])
      .superRefine((entries, ctx) => {
        entries.forEach((entry, index) => {
          if (parseAllowlistEntry(entry) === undefined) {
            const label =
              typeof entry === 'object'
                ? `regex ${JSON.stringify(entry.regex)}`
                : `host pattern ${JSON.stringify(entry)}`;
            ctx.addIssue({
              code: 'custom',
              path: [index],
              message: `Invalid exAppInvokableHostnames ${label}: unparseable or degenerate (dropped at runtime, risking unintended deny-all)`,
            });
          }
        });
      }),

    // Data Retention Configuration
    dataRetentionDays: z
      .object({
        // DynamoDB TTL設定（日数）
        dynamoDbTtl: z.number().min(1).default(364),
        // S3ファイルのライフサイクル設定（日数）
        s3FileExpiration: z.number().min(1).default(364),
      })
      .default({
        dynamoDbTtl: 364,
        s3FileExpiration: 364,
      }),

    // Database Removal Policy Configuration
    databaseRemovalPolicy: z.enum(['DESTROY', 'RETAIN']).default('DESTROY'),

    // Maintenance Mode
    maintenance: z.boolean().default(false),

    costConversion: z
      .object({
        // 変換後通貨（例: 'JPY'）。未設定なら converted を付与しない。
        toCurrency: z.string().default(''),
        // 適用レート（変換元通貨あたり converted 通貨の量）。0 以下や非有限値なら converted なし。
        rate: z.number().default(0),
        allowedFromCurrencies: z.array(z.string()).default([]),
      })
      .default({ toCurrency: '', rate: 0, allowedFromCurrencies: [] }),
  })
  .refine((data) => !(data.emailMfaRequired && !data.customEmailSender), {
    message: 'customEmailSender is required when emailMfaRequired is true',
  })
  .superRefine((data, ctx) => {
    const addIssue = (parameterName: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [parameterName], message });

    const subnetIds = data.closedNetworkSubnetIds ?? [];
    if (new Set(subnetIds).size !== subnetIds.length) {
      addIssue(
        'closedNetworkSubnetIds',
        'closedNetworkSubnetIds must not contain duplicate subnet IDs',
      );
    }

    // 既存 VPC をインポートする場合にのみ意味を持つパラメータ
    if (!data.closedNetworkVpcId) {
      const importOnlyParameters = {
        closedNetworkSubnetIds: subnetIds.length > 0,
        closedNetworkExcludedVpcEndpoints: data.closedNetworkExcludedVpcEndpoints.length > 0,
        closedNetworkExcludedGatewayVpcEndpoints:
          data.closedNetworkExcludedGatewayVpcEndpoints.length > 0,
        closedNetworkExistingApiGatewayVpcEndpointId: Boolean(
          data.closedNetworkExistingApiGatewayVpcEndpointId,
        ),
      };
      for (const [parameterName, specified] of Object.entries(importOnlyParameters)) {
        if (specified) {
          addIssue(
            parameterName,
            `closedNetworkVpcId is required when ${parameterName} is specified`,
          );
        }
      }
    }

    const conflicts = data.closedNetworkAdditionalVpcEndpoints.filter((name) =>
      data.closedNetworkExcludedVpcEndpoints.includes(name),
    );
    if (conflicts.length > 0) {
      addIssue(
        'closedNetworkAdditionalVpcEndpoints',
        `closedNetworkAdditionalVpcEndpoints and closedNetworkExcludedVpcEndpoints must not contain the same endpoint: ${conflicts.join(', ')}`,
      );
    }

    if (
      data.closedNetworkExcludedVpcEndpoints.includes('ApiGateway') &&
      !data.closedNetworkExistingApiGatewayVpcEndpointId
    ) {
      addIssue(
        'closedNetworkExistingApiGatewayVpcEndpointId',
        'closedNetworkExistingApiGatewayVpcEndpointId is required when closedNetworkExcludedVpcEndpoints contains ApiGateway',
      );
    }
    if (
      data.closedNetworkExistingApiGatewayVpcEndpointId &&
      data.closedNetworkAdditionalVpcEndpoints.includes('ApiGateway')
    ) {
      addIssue(
        'closedNetworkAdditionalVpcEndpoints',
        'closedNetworkAdditionalVpcEndpoints must not contain ApiGateway when closedNetworkExistingApiGatewayVpcEndpointId is specified',
      );
    }
  });

export type StackInput = z.infer<typeof stackInputSchema>;

/**
 * CDK Context と、env に対応する環境別パラメータからパラメータを決める（環境別パラメータを優先）。
 *
 * パラメータ同士の組み合わせも検証するため、検証は必ず両方をマージしたあとに 1 回だけ行う。
 * Context だけを先に検証すると、組み合わせの片方が環境別パラメータにある場合にエラーになる。
 */
export const resolveStackInput = (
  rawContext: Record<string, unknown>,
  deployEnvs: Record<string, Partial<StackInput>>,
): StackInput => {
  // コンテキスト値を適切な型にparseしてからvalidation
  const context = preprocessContextValues(rawContext);
  const env = context.env === undefined ? '' : context.env;
  const merged = { ...context, ...(typeof env === 'string' ? deployEnvs[env] : undefined) };

  return stackInputSchema.parse({
    ...merged,
    // zod は省略された値を既定値で補うとき、その既定値を検証しない。appEnv は既定値（空文字列）のまま
    // 通ると IAM ポリシーの環境分離が効かなくなるため、省略も空文字列の指定とみなしてエラーにする
    appEnv: merged.appEnv ?? '',
  });
};
