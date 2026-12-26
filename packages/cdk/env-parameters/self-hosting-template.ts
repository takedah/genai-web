import { StackInput } from '../lib/stack-input';

/**
 * 環境設定パラメータテンプレート
 *
 * 本フォークは閉域網（VPC + Private API + ALB+ECS Fargate Web）専用構成です。
 * インターネット公開コンポーネント（CloudFront、WAF、SAML、IP 許可リスト 等）は
 * 削除されています。
 *
 * 使用方法:
 * 1. このファイルをコピーして新しい環境設定ファイルを作成してください
 * 2. 各設定項目を自分の環境に合わせて変更してください
 * 3. センシティブな情報（認証情報、IPアドレスなど）は適切に管理してください
 */

export const selfHostingTemplateParams: Partial<StackInput> = {
  // ============================================================================
  // 基本設定
  // ============================================================================

  /**
   * 環境名
   * 必須: Yes
   * 例: 'prd', 'stg', 'dev'
   * この値はリソース名のプレフィックスとして使用されます
   */
  appEnv: 'your-environment-name',

  /**
   * ExApp（AIアプリ）が登録・実行できる API エンドポイントのホスト名ホワイトリスト
   * 必須: No（未指定・空配列は deny-all = ExApp 全停止）
   * 許可される値: ホスト完全一致 / '*.suffix' / '*'（全許可）/ { regex } (hostname 完全アンカー)
   *   文字列はホスト名だけを書く（https://・パス・ポートは書けない。ポートでは絞れず、どのポートにも一致する）
   *   日本語ドメインは punycode（xn--…）、IPv6 は角括弧付き（[2001:db8::1]）で書く。全体 253 文字・ラベル 63 文字まで
   * 例:
   *   ['api.example.com']                         … api.example.com だけを許可
   *   ['*.example.com']                           … example.com のサブドメインすべて（example.com 自体は含まない）
   *   ['example.com', '*.example.com']            … example.com とそのサブドメインすべて
   *   [{ regex: 'app-[0-9]+\\.example\\.com' }]  … app-1.example.com, app-42.example.com など
   * 注意: '*.suffix' と regex は、配下のサブドメインをすべて自組織で管理しているドメインにだけ使う。
   *       AWS API Gateway（*.execute-api.<region>.amazonaws.com）や GCP API Gateway（*.gateway.dev）は
   *       誰でもサブドメインを作れる共有ドメインなので、まとめて許可すると第三者の API まで通る。完全一致で列挙する
   * 注意: できるだけ完全一致・'*.suffix' で書く。regex では量指定子を入れ子にしない（例: '(.*\\.)*example\\.com'）。
   *       入れ子にすると、長いホスト名の登録で照合時間が指数的に増え、ExApp の Lambda が止まる
   * 注意: '*' を外してホスト名の列挙に変える前に、登録済みの全チームの AI アプリのエンドポイントを棚卸しする。
   *       列挙から漏れた AI アプリは、実行も編集もできなくなる
   */
  exAppInvokableHostnames: [],

  /**
   * ログレベル
   * オプション
   * 許可される値: 'DEBUG', 'INFO', 'WARN', 'ERROR'
   * デフォルト: 'INFO'
   */
  logLevel: 'INFO',

  // ============================================================================
  // Closed Network 設定（必須）
  // ============================================================================

  /**
   * 新規 VPC の CIDR
   * オプション
   * デフォルト: '10.1.0.0/16'
   */
  closedNetworkVpcCidr: '10.1.0.0/16',

  /**
   * Private Hosted Zone のドメイン名
   * 必須: Yes
   * ALB + ACM + Route53 で HTTPS を提供するために使用します
   * 例: 'genai.example.internal'
   */
  closedNetworkDomainName: 'genai.example.internal',

  /**
   * ACM 証明書 ARN
   * 必須: Yes
   * 注意: アプリのリージョン（modelRegion と同じ）で発行された証明書を指定してください。
   * us-east-1 ではありません（CloudFront を使わないため）。
   */
  closedNetworkCertificateArn:
    'arn:aws:acm:ap-northeast-1:123456789012:certificate/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',

  /**
   * 既存の Private Hosted Zone ID（任意）
   * オプション
   * 指定した場合は新規ゾーンを作成せず、既存ゾーンに ALB への A レコードを作成します。
   * ゾーン名は closedNetworkDomainName と一致している必要があります。
   * 指定しなければスタックが新規 PrivateHostedZone を作成します。
   */
  // closedNetworkPrivateHostedZoneId: 'Z1234567890ABC',

  /**
   * 追加で許可する execute-api VPC エンドポイント ID（任意）
   * オプション
   * デフォルト: []（アプリ VPC のエンドポイントのみ許可）
   *
   * 本プロジェクトの REST API は Private API で、リソースポリシーにより
   * アプリ VPC の execute-api エンドポイント経由のリクエストだけを許可しています。
   * オンプレミスの名前解決を共有リソース VPC の Route 53 インバウンドリゾルバーで行い、
   * かつ共有リソース VPC 側に execute-api エンドポイントを置く構成では、ブラウザからの
   * リクエストがそちらを通るため、ここにそのエンドポイント ID を指定しないと 403 になります。
   * 詳細は docs/オンプレミスからの名前解決設定.md を参照してください。
   */
  // closedNetworkAdditionalApiGatewayVpcEndpointIds: ['vpce-0123456789abcdef0'],

  /**
   * 利用者端末（オンプレミス）側の CIDR リスト
   * 必須: 専用線/VPN 越しのオンプレミス端末から利用する場合は Yes
   * VPC エンドポイント共通 SG と ALB の SG の許可対象に追加されます。
   * ブラウザは Cognito・API Gateway・Lambda・S3（署名付き URL）を VPC エンドポイント
   * 経由で直接呼び出すため、未設定だとオンプレミス端末からはサインインもできません。
   * 例: ['172.16.0.0/12', '192.168.10.0/24']
   */
  closedNetworkAllowedClientCidrs: [],

  // ============================================================================
  // 認証設定
  // ============================================================================

  /**
   * セルフサインアップ有効化
   * オプション
   * デフォルト: false
   */
  selfSignUpEnabled: false,

  /**
   * サインアップ許可メールドメイン
   * オプション
   * デフォルト: null (全てのドメインを許可)
   */
  // allowedSignUpEmailDomains: ['example.go.jp'],

  /**
   * カスタムメール送信設定（Same-Account SES + Tenant）
   * オプション
   * デフォルト: null (Cognito デフォルトメール)
   * 同一アカウントの検証済み SES Domain Identity を利用してメールを送信する設定
   * SES Tenant によるレピュテーション分離、Cognito Custom Email Sender Lambda Trigger を利用
   * SES は VPC エンドポイント経由で到達可能です。
   *
   * sesIdentityName: 同一アカウントの検証済み SES Domain Identity 名
   * fromAddress: 送信元メールアドレス（SES で検証済みのドメイン）
   *
   * SES Tenant 名は appEnv から自動生成されます（genai-${appEnv} 形式）
   *
   * 設定パターン:
   * - 既存動作維持: コメントアウトのまま（customEmailSender 未設定）
   * - Custom Sender のみ: customEmailSender を設定、emailMfaRequired は false
   * - フル構成: customEmailSender + emailMfaRequired: true
   *
   * 注意: emailMfaRequired を true にする場合は customEmailSender が必須です
   *
   * 前提条件:
   * - SES Domain Identity が同一アカウントで検証済みであること
   * - 本番環境では SES サンドボックス解除が必要
   */
  // customEmailSender: {
  //   sesIdentityName: 'example.go.jp',
  //   fromAddress: 'noreply@example.go.jp',
  // },

  /**
   * Email MFA 必須化
   * オプション
   * デフォルト: false
   * true にすると userid/password ユーザーのログイン時に Email MFA を必須化
   * 注意: true にする場合は customEmailSender の設定が必須です
   */
  // emailMfaRequired: true,

  /**
   * 再認証間隔（日数）
   * オプション
   * デフォルト: 7日
   * 設定可能範囲: 1〜365日
   */
  // reauthenticationIntervalDays: 7,

  /**
   * パスワードポリシー
   * オプション
   * デフォルト: minLength 8 / lowercase, uppercase, digits, symbols 全て必須
   * Cognito User Pool とカスタムパスワード再設定画面の両方に反映されます
   */
  // passwordPolicy: {
  //   minLength: 8,
  //   requireLowercase: true,
  //   requireUppercase: true,
  //   requireDigits: true,
  //   requireSymbols: true,
  // },

  // ============================================================================
  // フロントエンド設定
  // ============================================================================

  /**
   * 非表示ユースケース
   * オプション
   */
  // hiddenUseCases: {
  //   generate: false,    // テキスト生成
  //   translate: false,   // 翻訳
  //   image: false,       // 画像生成
  //   diagram: false,     // ダイアグラム生成
  // },

  /**
   * ホームページ用おすすめGovAI情報
   */
  govais_for_homepage: [
    // {
    //   title: 'サンプルアプリ',
    //   teamId: '00000000-0000-0000-0000-000000000000' as const,
    //   exAppId: 'your-app-id-here',
    //   description: 'このアプリの説明をここに記載',
    // },
  ],

  /**
   * トップチャット用システムプロンプト
   * オプション
   * トップページのチャット入力からチャットページに遷移する際に使用されるシステムプロンプト
   * 例: 'あなたはチャットでユーザを支援するAIアシスタントです。'
   */
  top_chat_system_prompt: `あなたはチャットでユーザを支援するAIアシスタントです。`,
  /**
   * オプション
   * トップページのチャットで使用するシステムプロンプトの表示タイトル
   * 例: 'AIアシスタント'
   */
  top_chat_system_prompt_title: 'AIアシスタント',

  // ============================================================================
  // モデル設定
  // ============================================================================

  /**
   * モデルリージョン
   * Closed Network ではアプリリージョンと同一でなければなりません。
   */
  modelRegion: 'ap-northeast-1',

  /**
   * モデルID一覧
   */
  modelIds: [
    'amazon.nova-lite-v1:0',
    'jp.anthropic.claude-haiku-4-5-20251001-v1:0',
    'jp.anthropic.claude-sonnet-4-5-20250929-v1:0',
  ],

  /**
   * 画像生成モデルID一覧
   */
  imageGenerationModelIds: ['amazon.nova-canvas-v1:0'],

  // ============================================================================
  // 監視設定
  // ============================================================================

  /**
   * 監視有効化
   * デフォルト: true
   */
  monitoring: true,

  /**
   * Slack通知設定
   */
  // slack: {
  //   enabled: false,
  //   workspaceId: 'T01234567',      // Slack Workspace ID
  //   channelId: 'C01234567',        // Slack Channel ID
  // },

  // ============================================================================
  // メンテナンスモード
  // ============================================================================

  /**
   * メンテナンスモード有効化
   * デフォルト: false
   */
  // maintenance: true
};
