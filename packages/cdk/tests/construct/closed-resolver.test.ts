import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, test } from 'vitest';
import { ClosedNetworkStack } from '../../lib/closed-network-stack';
import { stackInputSchema } from '../../lib/stack-input';
import {
  IMPORTED_VPC_CIDR,
  IMPORTED_VPC_ID,
  importedVpcContext,
  TEST_ENV,
} from '../helpers/imported-vpc';

const buildStack = (
  overrides: Record<string, unknown> = {},
  context: Record<string, unknown> = {},
) => {
  const app = new cdk.App({ context });
  const stack = new ClosedNetworkStack(app, 'TestClosedNetworkStack', {
    env: TEST_ENV,
    params: stackInputSchema.parse({
      appEnv: 'test',
      closedNetworkDomainName: 'genai.example.internal',
      closedNetworkCertificateArn:
        'arn:aws:acm:ap-northeast-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
      ...overrides,
    }),
  });
  return { app, stack };
};

type IngressRule = { CidrIp?: unknown; IpProtocol?: string; FromPort?: number; ToPort?: number };

const findResolverIngress = (template: Template): IngressRule[] => {
  const securityGroups = template.findResources('AWS::EC2::SecurityGroup', {
    Properties: { GroupDescription: 'Route 53 Resolver inbound endpoint' },
  });
  const [securityGroup] = Object.values(securityGroups);
  expect(securityGroup).toBeDefined();
  return securityGroup.Properties.SecurityGroupIngress;
};

describe('Route 53 Resolver inbound endpoint', () => {
  test('既定では作成しない', () => {
    const template = Template.fromStack(buildStack().stack);

    template.resourceCountIs('AWS::Route53Resolver::ResolverEndpoint', 0);
    expect(template.findOutputs('ResolverEndpointId')).toEqual({});
  });

  test('有効にすると 2 AZ のサブネットにインバウンドエンドポイントを作成し、ID を出力する', () => {
    const template = Template.fromStack(
      buildStack({ closedNetworkCreateResolverEndpoint: true }).stack,
    );

    const endpoints = Object.entries(
      template.findResources('AWS::Route53Resolver::ResolverEndpoint'),
    );
    expect(endpoints).toHaveLength(1);
    const [logicalId, endpoint] = endpoints[0];
    expect(endpoint.Properties.Direction).toBe('INBOUND');

    const subnetIds = endpoint.Properties.IpAddresses.map(
      (ip: { SubnetId: { Ref: string } }) => ip.SubnetId.Ref,
    );
    expect(new Set(subnetIds).size).toBe(2);
    expect(Object.keys(template.findResources('AWS::EC2::Subnet')).sort()).toEqual(
      [...subnetIds].sort(),
    );

    template.hasOutput('ResolverEndpointId', {
      Value: { 'Fn::GetAtt': [logicalId, 'ResolverEndpointId'] },
    });
  });

  test('VPC・利用者端末・DNS サーバーの CIDR から TCP/UDP 53 を許可し、重複はまとめる', () => {
    const { stack } = buildStack(
      {
        closedNetworkVpcId: IMPORTED_VPC_ID,
        closedNetworkCreateResolverEndpoint: true,
        closedNetworkAllowedClientCidrs: ['172.16.0.0/12', '192.168.10.0/24'],
        closedNetworkResolverAllowedCidrs: [
          '172.16.0.0/12', // 利用者端末の CIDR と重複
          IMPORTED_VPC_CIDR, // VPC の CIDR と重複
          '192.168.10.53/24', // 表記は違うが、AWS では利用者端末の CIDR と同じルールになる
          '10.0.0.53/32',
        ],
      },
      importedVpcContext({
        Isolated: [
          { id: 'subnet-0000000000000001a', az: 'ap-northeast-1a' },
          { id: 'subnet-0000000000000001c', az: 'ap-northeast-1c' },
        ],
      }),
    );

    const rules = findResolverIngress(Template.fromStack(stack)).map(
      (rule) => `${rule.CidrIp} ${rule.IpProtocol} ${rule.FromPort}-${rule.ToPort}`,
    );
    expect(rules.sort()).toEqual(
      [IMPORTED_VPC_CIDR, '172.16.0.0/12', '192.168.10.0/24', '10.0.0.53/32']
        .flatMap((cidr) => [`${cidr} tcp 53-53`, `${cidr} udp 53-53`])
        .sort(),
    );
  });

  test('新規作成する VPC の CIDR と重複する指定も、まとめて 1 つにする', () => {
    // VPC の CIDR はテンプレート上では参照になるため、設定値と比べて重複を除く必要がある
    const { stack } = buildStack({
      closedNetworkVpcCidr: '10.1.0.0/16',
      closedNetworkCreateResolverEndpoint: true,
      closedNetworkAllowedClientCidrs: ['10.1.0.0/16', '172.16.0.0/12'],
      closedNetworkResolverAllowedCidrs: ['10.1.1.1/16'],
    });

    const template = Template.fromStack(stack);
    const [vpcLogicalId] = Object.keys(template.findResources('AWS::EC2::VPC'));
    const vpcCidr = { 'Fn::GetAtt': [vpcLogicalId, 'CidrBlock'] };
    const rules = findResolverIngress(template);
    for (const protocol of ['tcp', 'udp']) {
      expect(
        rules.filter((rule) => rule.IpProtocol === protocol).map((rule) => rule.CidrIp),
      ).toEqual([vpcCidr, '172.16.0.0/12']);
    }
  });

  test('既存 VPC では指定したサブネットに、1 AZ につき 1 つだけ作成する', () => {
    const { stack } = buildStack(
      {
        closedNetworkVpcId: IMPORTED_VPC_ID,
        closedNetworkSubnetIds: [
          'subnet-0000000000000001a',
          'subnet-0000000000000002a',
          'subnet-0000000000000001c',
        ],
        closedNetworkCreateResolverEndpoint: true,
      },
      importedVpcContext({
        Private: [
          { id: 'subnet-0000000000000001a', az: 'ap-northeast-1a' },
          { id: 'subnet-0000000000000002a', az: 'ap-northeast-1a' },
          { id: 'subnet-0000000000000001c', az: 'ap-northeast-1c' },
        ],
      }),
    );

    Template.fromStack(stack).hasResourceProperties('AWS::Route53Resolver::ResolverEndpoint', {
      IpAddresses: [
        { SubnetId: 'subnet-0000000000000001a' },
        { SubnetId: 'subnet-0000000000000001c' },
      ],
    });
  });

  test('VPC の Lookup が完了していない初回 synth でもエラーにならない', () => {
    const { app } = buildStack({
      closedNetworkVpcId: IMPORTED_VPC_ID,
      closedNetworkCreateResolverEndpoint: true,
    });

    const missing = app.synth().manifest.missing ?? [];
    expect(missing.map((m) => m.provider)).toContain('vpc-provider');
  });
});
