import * as cdk from 'aws-cdk-lib';
import { selfHostingDevParams } from './env-parameters/self-hosting-dev';
import { selfHostingProdParams } from './env-parameters/self-hosting-prod';
import { resolveStackInput, StackInput } from './lib/stack-input';

// デプロイ先環境ごとのパラメータを定義する
const deploy_envs: Record<string, Partial<StackInput>> = {
  // 開発環境のサンプルパラメータ
  // '-dev': {
  //   appEnv: 'dev',
  //   logLevel: 'INFO',
  //   allowedSignUpEmailDomains: ['example.co.jp'],
  //   closedNetworkVpcCidr: '10.1.0.0/16',
  //   closedNetworkDomainName: 'genai.example.internal',
  //   closedNetworkCertificateArn:
  //     'arn:aws:acm:ap-northeast-1:123456789012:certificate/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  // },
  // 他環境も必要に応じて定義を追加可能
  '-selfHostingDev': selfHostingDevParams,
  '-selfHostingProd': selfHostingProdParams,
};

// 後方互換性のため、CDK Context > parameter.ts の順でパラメータを取得する
export const getParams = (app: cdk.App): StackInput => {
  // デフォルトでは CDK Context からパラメータを取得する。
  // env が deploy_envs で定義したものにマッチした場合は、
  // deploy_envs のパラメータを context よりも優先して使用する
  return resolveStackInput(app.node.getAllContext(), deploy_envs);
};
