// 既存 VPC のインポート（Vpc.fromLookup）を、AWS に接続せずにテストするためのヘルパー。
// CDK は Lookup の結果をコンテキストから読むため、同じキーで値を渡せば通信は発生しない。

export const TEST_ENV = { account: '123456789012', region: 'ap-northeast-1' };

export const IMPORTED_VPC_ID = 'vpc-0123456789abcdef0';
export const IMPORTED_VPC_CIDR = '10.20.0.0/16';

type SubnetType = 'Public' | 'Private' | 'Isolated';
// routeTableId を省略した場合は、サブネットごとに別のルートテーブルを使う
type SubnetDefinition = { id: string; az: string; routeTableId?: string };

const VPC_CONTEXT_KEY = [
  'vpc-provider',
  `account=${TEST_ENV.account}`,
  `filter.vpc-id=${IMPORTED_VPC_ID}`,
  `region=${TEST_ENV.region}`,
  'returnAsymmetricSubnets=true',
].join(':');

export const importedVpcContext = (
  subnets: Partial<Record<SubnetType, SubnetDefinition[]>>,
): Record<string, unknown> => ({
  [VPC_CONTEXT_KEY]: {
    vpcId: IMPORTED_VPC_ID,
    vpcCidrBlock: IMPORTED_VPC_CIDR,
    ownerAccountId: TEST_ENV.account,
    availabilityZones: [],
    subnetGroups: Object.entries(subnets).map(([type, definitions]) => ({
      name: type,
      type,
      subnets: definitions.map(({ id, az, routeTableId }, index) => ({
        subnetId: id,
        cidr: `10.20.${index}.0/24`,
        availabilityZone: az,
        routeTableId: routeTableId ?? id.replace('subnet-', 'rtb-'),
      })),
    })),
  },
});

// VPC を新規作成するときに CDK が参照する AZ 一覧
export const availabilityZonesContext = (azs: string[]): Record<string, unknown> => ({
  [`availability-zones:account=${TEST_ENV.account}:region=${TEST_ENV.region}`]: azs,
});
