import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { ClosedNetworkStack } from '../../lib/closed-network-stack';
import { stackInputSchema } from '../../lib/stack-input';
import { IMPORTED_VPC_ID, importedVpcContext } from '../helpers/imported-vpc';

const baseInput = {
  closedNetworkDomainName: 'genai.example.internal',
  closedNetworkCertificateArn:
    'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
};

const params = stackInputSchema.parse(baseInput);

describe('ClosedNetworkStack', () => {
  test('TGW 後付け用に VPC / サブネット / ルートテーブルの ID をエクスポートする', () => {
    const app = new cdk.App();
    const stack = new ClosedNetworkStack(app, 'TestClosedNetworkStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
      params,
    });

    const outputs = Template.fromStack(stack).toJSON().Outputs ?? {};
    const exportNames = Object.values(outputs)
      .map((o) => (o as { Export?: { Name?: string } }).Export?.Name)
      .filter((n): n is string => Boolean(n));

    expect(exportNames).toContain('TestClosedNetworkStack-VpcId');
    // 2 AZ 分のサブネット ID とルートテーブル ID がエクスポートされること
    expect(exportNames.filter((n) => n.includes('-SubnetId-')).length).toBe(2);
    expect(exportNames.filter((n) => n.includes('-RouteTableId-')).length).toBe(2);
  });

  test('既存 VPC をインポートする場合は、VPC もサブネットもエクスポートしない', () => {
    const app = new cdk.App({
      context: importedVpcContext({
        Private: [
          { id: 'subnet-0000000000000001a', az: 'ap-northeast-1a' },
          { id: 'subnet-0000000000000001c', az: 'ap-northeast-1c' },
        ],
      }),
    });
    const stack = new ClosedNetworkStack(app, 'TestClosedNetworkStack', {
      env: { account: '123456789012', region: 'ap-northeast-1' },
      params: stackInputSchema.parse({
        ...baseInput,
        closedNetworkVpcId: IMPORTED_VPC_ID,
        closedNetworkSubnetIds: ['subnet-0000000000000001a', 'subnet-0000000000000001c'],
      }),
    });

    const template = Template.fromStack(stack);
    expect(template.toJSON().Outputs).toBeUndefined();
    template.resourceCountIs('AWS::EC2::VPC', 0);
    // アプリのドメインのゾーンは、インポートした VPC に関連付けて作成する
    template.hasResourceProperties('AWS::Route53::HostedZone', {
      VPCs: [{ VPCId: IMPORTED_VPC_ID, VPCRegion: 'ap-northeast-1' }],
    });
  });

  test('customEmailSender を設定した場合のみ SES のエンドポイントを作成する', () => {
    const hasSesEndpoint = (overrides: Record<string, unknown>) => {
      const stack = new ClosedNetworkStack(new cdk.App(), 'TestClosedNetworkStack', {
        env: { account: '123456789012', region: 'ap-northeast-1' },
        params: stackInputSchema.parse({ ...baseInput, ...overrides }),
      });
      const endpoints = Template.fromStack(stack).findResources('AWS::EC2::VPCEndpoint', {
        Properties: { ServiceName: 'com.amazonaws.ap-northeast-1.email' },
      });
      return Object.keys(endpoints).length > 0;
    };

    expect(hasSesEndpoint({})).toBe(false);
    expect(
      hasSesEndpoint({
        customEmailSender: {
          sesIdentityName: 'example.go.jp',
          fromAddress: 'noreply@example.go.jp',
        },
      }),
    ).toBe(true);
    // 他のワークロードのために、機能を使わなくても維持できる
    expect(hasSesEndpoint({ closedNetworkAdditionalVpcEndpoints: ['Ses'] })).toBe(true);
  });

  test('region と modelRegion が一致しない場合はエラーになる', () => {
    const app = new cdk.App();

    expect(
      () =>
        new ClosedNetworkStack(app, 'TestClosedNetworkStack', {
          env: { account: '123456789012', region: 'us-east-1' },
          params, // modelRegion はデフォルトの ap-northeast-1
        }),
    ).toThrow(/must match/);
  });
});
