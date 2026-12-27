// VPC エンドポイントの識別名。
// パラメータのスキーマ（stack-input.ts の z.enum）と実装（closed-vpc.ts のサービス定義）の
// 両方がこの定数を参照し、識別名が食い違うと型エラーになるようにしている。

// 既定で作成する Interface 型エンドポイント
export const STANDARD_VPC_ENDPOINT_NAMES = [
  'ApiGateway',
  'Lambda',
  'CognitoIdp',
  'CognitoIdentity',
  'Bedrock',
  'Transcribe',
  'S3',
  'Ecr',
  'EcrDocker',
  'CloudWatchLogs',
  'CloudWatch',
  'Sts',
  'SecretsManager',
  'Sqs',
  'Kms',
] as const;

// 特定のパラメータを設定したときだけ作成する Interface 型エンドポイント
export const OPTIONAL_VPC_ENDPOINT_NAMES = ['SageMakerRuntime', 'Ses'] as const;

export const INTERFACE_VPC_ENDPOINT_NAMES = [
  ...STANDARD_VPC_ENDPOINT_NAMES,
  ...OPTIONAL_VPC_ENDPOINT_NAMES,
] as const;

export const GATEWAY_VPC_ENDPOINT_NAMES = ['S3', 'DynamoDb'] as const;

export type StandardVpcEndpointName = (typeof STANDARD_VPC_ENDPOINT_NAMES)[number];
export type OptionalVpcEndpointName = (typeof OPTIONAL_VPC_ENDPOINT_NAMES)[number];
export type InterfaceVpcEndpointName = (typeof INTERFACE_VPC_ENDPOINT_NAMES)[number];
export type GatewayVpcEndpointName = (typeof GATEWAY_VPC_ENDPOINT_NAMES)[number];
