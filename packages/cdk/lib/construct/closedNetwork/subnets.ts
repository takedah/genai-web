import { cloud_assembly_schema, ContextProvider, Stack, Token } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

/**
 * Vpc.fromLookup の結果が cdk.context.json にまだ無く、CDK がダミーのサブネットを返しているか。
 *
 * この間にサブネットの検証でエラーを投げると、CDK が Lookup の必要性（missing context）を
 * 記録する前に synth が止まり、いつまでも Lookup が実行されない。検証は必ずこの判定のあとに行う。
 *
 * subnetType を指定して selectSubnets を呼ぶと、該当するサブネットが無い VPC で例外になるため、
 * 空の subnets を渡して判定だけを取り出している。
 */
export const isVpcLookupPending = (vpc: ec2.IVpc): boolean =>
  vpc.selectSubnets({ subnets: [] }).isPendingLookup === true;

/**
 * VPC を新規作成するときに使う AZ 一覧が cdk.context.json にまだ無く、CDK がダミーの AZ を返しているか。
 *
 * isVpcLookupPending と同じ理由で、AZ の検証は必ずこの判定のあとに行う。
 */
export const isAzLookupPending = (scope: Construct): boolean => {
  const stack = Stack.of(scope);
  // デプロイ先が未確定のスタックでは、CDK は AZ 一覧を取得しない
  if (Token.isUnresolved(stack.account) || Token.isUnresolved(stack.region)) {
    return false;
  }
  const { key } = ContextProvider.getKey(stack, {
    provider: cloud_assembly_schema.ContextProvider.AVAILABILITY_ZONE_PROVIDER,
  });
  return stack.node.tryGetContext(key) === undefined;
};

/**
 * SubnetSelection を解決し、1 つの AZ につき最大 1 サブネットに絞る。
 *
 * ALB と Interface 型 VPC エンドポイントは、同じ AZ のサブネットを複数指定するとデプロイが失敗する。
 * CDK は selection に subnets を直接指定すると onePerAz や subnetFilters を無視するため、
 * 解決後のサブネットにフィルターを直接適用する。
 */
export const selectOneSubnetPerAz = (
  vpc: ec2.IVpc,
  selection: ec2.SubnetSelection,
): ec2.ISubnet[] => ec2.SubnetFilter.onePerAz().selectSubnets(vpc.selectSubnets(selection).subnets);

export const countAzs = (subnets: ec2.ISubnet[]): number =>
  new Set(subnets.map((subnet) => subnet.availabilityZone)).size;
