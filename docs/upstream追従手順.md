# フォーク元（upstream）追従手順

本ドキュメントは、フォーク元 [digital-go-jp/genai-web](https://github.com/digital-go-jp/genai-web)（upstream）の更新を本プロジェクトへ取り込む手順と、衝突を解決するときの判断基準をまとめたものです。

## 基本方針

- 取り込みには必ず正式な `git merge upstream/main`（マージコミット）を使います。squash マージやパッチの適用は使いません。
  - squash で取り込むと、git の履歴にマージが記録されず、merge-base が進みません。その結果、解決済みの衝突が次回以降のマージで再発します。2026-07 に一度この状態になり、履歴の修復が必要になりました（コミット `a7c0ca2`）。
- `packages/web`（フロントエンドのコード）は upstream と完全に一致した状態（差分ゼロ）を維持します。挙動を変えたい場合は、フロントエンドのコードを変えずに、CDK から渡す環境変数やパラメータで制御します。
  - 例えば SAML 認証は CDK から `VITE_APP_SAMLAUTH_ENABLED` を渡さないことで無効にしています。この環境変数が未定義の場合、フロントエンドはユーザープール認証を使います。
- CDK の閉域対応のコードは `packages/cdk/lib/construct/closedNetwork/` と `packages/cdk/fargate-s3-server/` に分けて置きます。upstream のファイルへの直接の変更は、呼び出しの差し替えや分岐の追加程度にとどめます。

## 手順

コマンドは、特に断りがない限りリポジトリのルートディレクトリで実行してください。

### 1. upstream の更新確認

```bash
git fetch upstream
git log --oneline upstream/main --not main
```

何も表示されなければ、取り込む更新はありません。upstream は「Update from private repo」という squash された PR の単位で更新されます。

### 2. 作業ブランチの作成とマージ

始める前に、未コミットの変更がないことを確認します。変更が残っていると、手順 7 で無関係な変更までマージコミットに含めてしまうおそれがあります。

```bash
git status --short   # 何も出力されなければ、未コミットの変更はない
git checkout main && git pull origin main
git checkout -b merge-upstream-YYYYMMDD
git merge --no-commit --no-ff upstream/main
```

`--no-commit` を付けると、衝突がなくてもコミットの直前で止まります。以降の手順で加えた修正、更新したスナップショット、取り込み履歴を、同じマージコミットに含めるためです。コミットは手順 7 で行います。

### 3. 衝突の解決と追加変更の確認

衝突が起きるのは、共通祖先（merge-base）から見て、upstream と本フォークの変更が同じ箇所で競合した場合です。本フォークの独自の変更は共通祖先との差分として残り続けるため、前回のマージ以降にフォーク側で変更していないファイルでも衝突することがあります。解決するときは、「[upstream から意図的に変えている点](#upstream-から意図的に変えている点)」に該当するかどうかで採否を判断します。

衝突の有無にかかわらず、次の 4 点を確認してください。

#### `packages/web` の差分

差分ゼロを維持しているため、原則として衝突しません。衝突した場合は upstream 側を採用します。解決後に、次のコマンドの出力が空になることを確認してください。

```bash
git diff upstream/main -- packages/web
```

#### 新しい Lambda

`packages/cdk/lib` 配下では、本フォークの閉域対応（`vpc`、`lambdaVpcProps`、`closedWeb` など）を維持しながら、upstream の追加を取り込みます。

upstream が新しい Lambda を追加した場合は、`lambdaVpcProps` を適用して閉域 VPC のサブネットに配置してください。書き方は `packages/cdk/lib/construct/api.ts` を参照してください。

Lambda を含むコンストラクトやスタックが増えた場合は、`vpc` と一緒に `vpcSubnets` も渡してください。渡し忘れると、既存 VPC をインポートする構成では、指定したサブネットに Lambda が配置されません。VPC を新規作成する構成では問題が起きず、気づきにくいので注意してください。

#### 新しい AWS サービス（SDK クライアント）

upstream が新しい AWS サービス（`@aws-sdk/client-*`）を呼び出すようになった場合は、対応する VPC エンドポイントが必要です。エンドポイントがないと、閉域 VPC からの通信は接続待ちのままタイムアウトします。この問題は型チェックや `cdk synth` では検出できないため、必ず次のコマンドで確認してください。

```bash
# Lambda が使っている SDK クライアントの一覧
grep -rhoE "@aws-sdk/client-[a-z0-9-]+" packages/cdk/lambda --include="*.ts" | sort -u

# マージ前（main）から増減した import の行だけを表示
git diff main -- packages/cdk/lambda | grep -E '^[+-].*@aws-sdk/client-'
```

クライアントが増えていた場合は、次のとおり対応します。

1. 次の表のとおり、`packages/cdk` 配下のファイルにエンドポイントを追加します。特定のパラメータを設定したときだけ使うサービスは「条件付きで作成する場合」、それ以外は「既定で作成する場合」の列に従います。

   | ファイル | 既定で作成する場合 | 条件付きで作成する場合 |
   |---|---|---|
   | `lib/construct/closedNetwork/vpc-endpoint-names.ts` | `STANDARD_VPC_ENDPOINT_NAMES` に追加 | `OPTIONAL_VPC_ENDPOINT_NAMES` に追加 |
   | `lib/construct/closedNetwork/closed-vpc.ts` | `VPC_ENDPOINTS` に追加 | `OPTIONAL_VPC_ENDPOINTS` に追加し、作成の要否を受け取る props を `ClosedVpcProps` と `resolveInterfaceEndpointNames` に追加 |
   | `lib/closed-network-stack.ts` | 変更不要 | パラメータから作成の要否を判定し、`ClosedVpc` に渡す |
   | `tests/construct/closed-vpc.test.ts` | エンドポイントの数とサービス名の期待値を更新 | 作成する場合と作成しない場合のテストを追加 |
   | `env-parameters/self-hosting-template.ts` | 指定できる識別名の一覧を更新 | 指定できる識別名の一覧を更新 |

2. 条件付きで作成する場合は、`closed-network-stack.ts` から `ClosedVpc` に作成の要否を渡していることを確認します。既存の実装と同じように props を省略可能にすると、渡し忘れても型エラーになりません。渡し忘れた場合、既定ではエンドポイントが作成されないため、`tests/construct/closed-network-stack.test.ts` でも、パラメータを設定するとエンドポイントが作成されることを確認してください。
3. ブラウザから直接呼び出すサービスが増えた場合は、オンプレミスからの名前解決も必要になるため、[オンプレミスからの名前解決設定](./オンプレミスからの名前解決設定.md) も更新します。

#### Lambda ランタイムのバージョン

upstream が Lambda ランタイム（`Runtime.NODEJS_XX_X`）を上げた場合は、フォーク側で追加したコンストラクトに古いバージョンが残っていないかを確認します。次のコマンドで表示されるバージョンが 1 種類だけなら問題ありません。

```bash
grep -rn 'NODEJS_[0-9]*_X' packages/cdk --include='*.ts' --exclude='*.d.ts' --exclude-dir=node_modules \
  | grep -o 'NODEJS_[0-9]*_X' | sort | uniq -c
```

`packages/cdk/fargate-s3-server/Dockerfile` のベースイメージ（`node:XX-slim`）はフォーク独自のファイルなので、マージでは更新されません。ビルドと実行の 2 つのステージを、どちらも Lambda ランタイムと同じメジャーバージョンに手動で変更してください。あわせて、[閉域ネットワーク対応の変更点](./閉域ネットワーク対応の変更点.md) のベースイメージとランタイムの記述も更新します。ベースイメージを変更すると、次回の `cdk deploy` でコンテナイメージが再ビルドされます。

#### 変更元の調べ方

どちらの変更か判断に迷った場合は、共通祖先からの差分を両側で確認します。

```bash
MB=$(git merge-base main upstream/main)
git diff $MB main -- <file>           # フォーク側の変更（維持している独自の変更すべて）
git diff $MB upstream/main -- <file>  # upstream 側の変更（今回取り込む変更）
```

### 4. ツールチェーン（Node / npm）の更新

upstream は Node と npm の指定バージョンも更新します（`.node-version`、`mise.toml`、`package.json` の `engines`、`.github/*.yaml.example`）。マージ後は手元のツールチェーンも入れ直してください。

`package.json` には `engineStrict: true` がありますが、`.npmrc` の `engine-strict=false` が優先されます。そのため、バージョンがずれていても `npm install` はエラーになりません。実際に、フロントエンドをビルドする CodeBuild は `nodejsVersion: 22`（`web.ts`）のままで、`engines` に Node 24 を指定した `npm ci` が通っています。ずれに気づけないため、次のコマンドで確認してください。

```bash
git diff main -- .node-version mise.toml package.json   # バージョン変更の有無を確認
mise install                                            # mise.toml のバージョンを導入
node -v && npm -v                                       # mise.toml と一致することを確認
```

### 5. 依存関係の更新

`package.json` が変わっていた場合は、lockfile を更新します。`package-lock.json` が衝突した場合は、先に解決してステージしておいてください。

```bash
npm install
git diff --name-only -- package-lock.json   # 何も出力されなければ、マージ結果の lockfile と整合している
```

### 6. 検証

#### 前提条件

検証の前に、次の 3 点を確認してください。

- 必ず `mise.toml` と `engines` で指定されたバージョンの Node を使ってください。指定より新しい Node（Node 26 など）で web のテストを実行すると、Node 本体の実験的な `localStorage` が jsdom のものより優先され、コードとは無関係に多数のテストが失敗します。
- 配信サーバー（`packages/cdk/fargate-s3-server`）は npm workspaces に含まれていません。依存パッケージが入っていないと、`fargate-s3-server.test.ts` が失敗し、`tsc --noEmit` のエラーも増えます。リポジトリを新しく clone した環境では `npm ci --prefix packages/cdk/fargate-s3-server` も実行してください。
- `cdk synth` と `tsc --noEmit` には、環境別の設定ファイルが必要です。`packages/cdk/parameter.ts` が読み込む `env-parameters/self-hosting-dev.ts` と `env-parameters/self-hosting-prod.ts` は `.gitignore` の対象なので、clone しただけの環境にはありません。ない場合は、次の手順でテスト用のファイルを用意してください。

```bash
# -n を付けているので、既存のファイルは上書きしない
cp -n packages/cdk/env-parameters/self-hosting-template.ts packages/cdk/env-parameters/self-hosting-dev.ts
cp -n packages/cdk/env-parameters/self-hosting-template.ts packages/cdk/env-parameters/self-hosting-prod.ts
```

コピーしたあとに、エクスポートする変数名 `selfHostingTemplateParams` を、`self-hosting-dev.ts` では `selfHostingDevParams` に、`self-hosting-prod.ts` では `selfHostingProdParams` に変更します。

#### 検証コマンド

すべてリポジトリのルートディレクトリで実行します。

```bash
# テスト
npm run cdk:test
npm run web:test
npm run common:test

# 型チェックと lint
npm run cdk:typecheck:tests                # テストコード（tsconfig.json の対象外なので別に実行する）
npm -w packages/cdk exec -- tsc --noEmit   # CDK と Lambda のコード
npm run cdk:lint

# テンプレートの合成（AWS の認証情報は不要）
AWS_REGION=ap-northeast-1 CDK_DEFAULT_ACCOUNT=123456789012 \
  npm -w packages/cdk exec -- cdk synth --quiet --context env=-selfHostingProd

# フロントエンドのビルド
npm run web:build

# packages/web が upstream と完全に一致していること（何も出力されなければ問題なし）
git diff upstream/main -- packages/web
```

`cdk synth` では `AWS_REGION` を指定してください。リージョンの設定がない環境では us-east-1 とみなされ、アプリのリージョンと `modelRegion` の一致チェックでエラーになります。

#### スナップショットの更新

マージで CloudFormation テンプレートが変わると、`tests/stacks.snapshot.test.ts` が失敗します。これは想定どおりの動作で、表示された差分をレビューします。内容を確認し、意図した変更であればスナップショットを更新してください。

```bash
npm -w packages/cdk exec -- vitest run tests/stacks.snapshot.test.ts      # 差分を表示
npm -w packages/cdk exec -- vitest run tests/stacks.snapshot.test.ts -u   # 妥当と判断したら更新
```

このとき、インターネット向けのリソースが復活していないか、Lambda が VPC の外に出ていないかなど、想定外のリソースの増減がないことも確認します。

#### 既知のエラーとの比較

`tsc --noEmit` と `npm run cdk:lint` はマージ前からエラーで終了します（「[upstream 由来の既知の問題](#upstream-由来の既知の問題)」を参照）。エラーと警告が新しく増えていないことを確認できれば問題ありません。判断に迷った場合は、マージ前の `main` を別の worktree に取り出し、同じコマンドを実行して件数を比べます。

```bash
# マージ前の main を、新しい一時ディレクトリに取り出す
PRE_MERGE="$(mktemp -d)/genai-web"
git worktree add --detach "$PRE_MERGE" main

# 依存パッケージと、型チェックに必要な環境別の設定ファイルを用意する
(cd "$PRE_MERGE" && npm ci && npm ci --prefix packages/cdk/fargate-s3-server)
cp packages/cdk/env-parameters/self-hosting-dev.ts packages/cdk/env-parameters/self-hosting-prod.ts \
  "$PRE_MERGE/packages/cdk/env-parameters/"

# マージ前の件数
(cd "$PRE_MERGE" && npm -w packages/cdk exec -- tsc --noEmit | grep -c 'error TS')
(cd "$PRE_MERGE" && npm -w packages/cdk exec -- biome lint lib lambda --reporter=summary)

# マージ後の件数
npm -w packages/cdk exec -- tsc --noEmit | grep -c 'error TS'
npm -w packages/cdk exec -- biome lint lib lambda --reporter=summary

# 上で作成した worktree を削除する
git worktree remove --force "$PRE_MERGE"
```

> **`npm run web:format` と `npm run web:format:test` は実行しないでください。** どちらも中身は `biome format --write` で、`packages/web` のファイルを書き換えるため、差分ゼロの方針が崩れます。誤って実行した場合は、`git checkout -- packages/web` で元に戻します。

### 7. コミットと main へのマージ

コミットの前に、「[取り込み履歴](#取り込み履歴)」に今回の内容を追記します。次に、衝突の印が残っていないことと変更内容を確認し、ステージします。

```bash
git grep -nE '^(<<<<<<<|>>>>>>>) '   # 何も出力されなければ、衝突の印は残っていない
git status --short                   # 変更したファイルと、未追跡のファイルを確認
git diff main --stat                 # マージ全体の変更内容を確認

git add -u                           # 追跡しているファイルの変更をステージ
git add <新しく作成したファイル>         # 新しいファイルがある場合だけ、名前を指定して追加
git diff --cached --stat             # コミットに含まれる内容を確認

# ステージした内容に衝突の印が残っていないことを確認（何も出力されなければ問題ない）
# upstream の文書にある行末の空白は、対象から除いている
git -c core.whitespace=-trailing-space diff --cached --check
```

問題がなければ、マージコミットを作成して main に取り込みます。

```bash
git commit   # マージコミット。取り込んだ内容と採否の判断を本文に書いておくと次回の参考になる
git checkout main
git merge merge-upstream-YYYYMMDD   # fast-forward で問題ない
git push origin main
git branch -d merge-upstream-YYYYMMDD
```

PR でレビューする場合は、`git push origin merge-upstream-YYYYMMDD` を実行してから PR を作成し、マージ後にブランチを削除します。PR は squash せず、マージコミットとして取り込んでください。

## upstream から意図的に変えている点

### upstream のファイルに加えている必須の変更

次の変更は閉域構成に欠かせません。upstream 側の変更と衝突した場合も、必ず残してください。

| ファイル（`packages/cdk/lib/` 以下） | 変更内容 | 失われた場合の影響 |
|---|---|---|
| `construct/api.ts`、`construct/auth.ts`、`construct/password-reset-api.ts`、`construct/transcribe.ts`、`construct/team-access-control.ts`、`construct/logging.ts` | すべての Lambda を `lambdaVpcProps` で閉域 VPC に配置（`logging.ts` は `vpc` と `vpcSubnets` を直接指定） | Lambda が閉域 VPC の外に配置されます |
| `construct/api.ts`、`construct/team-access-control.ts` | REST API を `EndpointType.PRIVATE` にし、リソースポリシーで VPC エンドポイントを制限（`closedNetworkAdditionalApiGatewayVpcEndpointIds` による追加の許可を含む） | API がインターネットから到達できるエンドポイントになります |
| `create-stacks.ts` | `DeletionPolicySetter` の対象から `AWS::DynamoDB::Table` を除外 | `databaseRemovalPolicy: 'RETAIN'` の指定が `DESTROY` で上書きされ、スタックの削除時にテーブルも削除されます |
| `construct/monitoring.ts` | ALB、ターゲットグループ、Fargate のアラームを追加 | 配信レイヤーの障害を検知できなくなります |
| `construct/web.ts` | ビルド成果物を `ClosedWeb` のバケットに配置し、SAML 用の環境変数を渡さない | 閉域で使えない CloudFront での配信や SAML 認証に戻ります |

このほか、`create-stacks.ts`、`generative-ai-use-cases-stack.ts`、`logging-stack.ts`、`team-access-control-stack.ts` では、`ClosedNetworkStack` が用意した VPC とサブネット（`vpc`、`vpcSubnets`）などを各コンストラクトに渡しています。変更の詳細は [閉域ネットワーク対応の変更点](./閉域ネットワーク対応の変更点.md) を参照してください。

### 不採用の機能

次の機能は、upstream 側で変更があっても取り込みません。

| 機能 | 理由 |
|---|---|
| SAML 認証（`samlAuthEnabled` と、関連するスキーマ、`CfnOutput`） | 閉域構成では Cognito Hosted UI を使えません。フロントエンドのコードは upstream のまま残し、環境変数を渡さないことで無効にしています |
| WAF（`allowedIpV4AddressRanges`、`allowedIpV6AddressRanges`、`allowedCountryCodes`） | CloudFront を使わない閉域構成では不要です。接続元は、VPC への到達性とセキュリティグループで制限します |
| CloudFront のカスタムドメイン（`useHostedZone`、`hostName`、`domainName`、`hostedZoneId`、`certificateArn`） | 閉域構成では内部 ALB と Private Hosted Zone を使います（`closedNetworkDomainName` など） |
| Bedrock Flows（`flows`） | 使用していません。Bedrock Agents Classic の削除（2026-07）と同じ方針です |
| `vpcIdForInvokeExApp` と `invoke-exapp-lambda-vpc.ts` による専用 VPC | すべての Lambda を閉域 VPC（`ClosedVpc`）に配置するため不要です |
| `RetrieveKnowledgeBaseRequest` 型（`packages/types`） | 参照箇所がないため、Bedrock Agents 関連の削除に合わせて取り除きました |
| `transcribe:StartStreamTranscriptionWebSocket` の権限の付与 | フロントエンドに呼び出し箇所がなく、使用していません |

### 削除したファイルと未使用のまま残しているファイル

次の 2 ファイルは削除しています。マージで modify/delete の衝突が出た場合は、削除を維持してください。

- `packages/cdk/lib/app-domain-stack.ts`：削除したパラメータ（カスタムドメイン）に依存しているため、復活できません。
- `packages/cdk/lib/cloud-front-waf-stack.ts`：削除したパラメータ（WAF）に依存しているため、復活できません。

`packages/cdk/lib/construct/common-web-acl.ts` と `packages/cdk/lib/construct/invoke-exapp-lambda-vpc.ts` は削除したパラメータに依存していません。modify/delete の衝突を避けるため、どこからも参照しない状態で残しています。

### upstream 由来の既知の問題

次の問題は upstream と同じファイルを維持するために、フォークでは修正しません。upstream 側で修正されれば解消します。いずれもマージ前から起きているため、追従作業では件数が増えていないことだけを確認します。

#### 型エラー（`invokeExApp.ts`）

`packages/cdk/lambda/invokeExApp.ts` で、`tsc --noEmit` の型エラーが 3 件出ます（`responseBody: unknown` のプロパティへのアクセス）。テスト（vitest）とデプロイには影響しません。

#### lint のエラー

`npm run cdk:lint`（`biome lint lib && biome lint lambda`）はエラーで終了します。2026-12 時点（`d606011`）の件数は次のとおりです。

| 対象 | エラー | 警告 | info |
|---|---|---|---|
| `lib` | 0 件 | 10 件 | 0 件 |
| `lambda` | 4 件 | 40 件 | 6 件 |

エラーの内訳は、`lambda/createMessages.ts` の `noControlCharactersInRegex` が 2 件、`lambda/utils/bedrockApi.ts` の `noImplicitAnyLet` が 1 件、`lambda/utils/models.ts` の `noDoubleEquals` が 1 件で、すべて upstream 由来のファイルです。GitHub Actions の CI（`.github/genai-ci-cdk.yaml.example`）は lint を実行しないため、デプロイは止まりません。

#### テストコードが検査の対象外になっている

- `packages/cdk/tests` は biome の対象外です。`biome.json` の `files.includes` が GenU 由来の `packages/cdk/test/**`（単数形）のままで、本リポジトリの `tests`（複数形）と一致しないためです。`packages/cdk` の `format` スクリプトは `tests` を指定していますが、エラーを出さずに対象から外れます。この設定は upstream と同じなので、直す場合は upstream に報告します。
- テストコードは `tsconfig.json` の `exclude` で型チェックの対象からも外れています。代わりに、`tsconfig.test.json` と `npm run cdk:typecheck:tests` を用意しています。upstream 由来のテストのうち型エラーが出るものは、`tsconfig.test.json` の `exclude` に列挙しています。upstream 側で解消されたら、`exclude` から削除してください。

#### ダイアグラム生成の PNG ダウンロード

ダイアグラム生成で、PNG のダウンロードが失敗します。閉域構成に起因する問題ではなく、ラベル付きのフローチャートであれば upstream の環境でも同じように失敗します。

原因は次のとおりです。

1. `packages/web/src/features/generate-diagram/invoke/components/Mermaid.tsx` が `htmlLabels: true` で mermaid を初期化しているため、生成される SVG にはノードのラベルが `<foreignObject>`（XHTML）として埋め込まれます。
2. `DownloadButton.tsx` は PNG を出力するときに、SVG を `data:` URI にして `<img>` で読み込み、canvas に描画します。
3. ブラウザは `<img>` で読み込んだ SVG を「secure static mode」で扱い、`foreignObject` を描画しません。その結果 `img.onerror` が発生し、Console に `PNG出力エラー:` と表示されます。`reject` に渡るのが `Error` ではなく `Event` オブジェクトなので、Console の表示から原因を読み取るのは困難です。

SVG のダウンロードは `<img>` を使わないため、正常に動作します。`packages/web` は差分ゼロを維持する方針なので、フォークでは修正せず（2026-09-13 判断）、利用者には SVG でのダウンロードを案内します。

#### `create-common-app-team.sh` の日時

`scripts/create-common-app-team.sh` は `date +%s%3N`（GNU date 専用の書式）を使っています。macOS の BSD date で実行すると、`createdDate` が `17892726683N` のような不正な値になりますが、Linux と CI では正常に動作します。

macOS から実行する場合は、GNU 互換の `date` を PATH の先頭に置いてください。フォークでは修正しない方針です（2026-09-13 判断）。

## 取り込み履歴

| 日付 | upstream | 取り込み内容 | 備考 |
|---|---|---|---|
| 2026-07-06 | PR #31（`v1.3.0`） | 記録なし | squash で取り込んでいた履歴を修復しました（`a7c0ca2`）。Bedrock Agents Classic の依存を削除しました |
| 2026-09-12 | PR #43（`v1.3.1`） | Node 24.18.0 / npm 12.0.1 への更新、Lambda ランタイムの `NODEJS_24_X` への更新、`appEnv` のバリデーションの強化、`validationErrorMessage` ユーティリティの追加、依存パッケージの更新（jsdom 30 / biome 2.5.7 ほか） | 衝突なしで自動マージできました。`packages/web` は差分ゼロを維持しています |
| 2026-10-25 | PR #54, #56（`v1.3.2`〜`v1.3.3`） | Node 24.22.1 への更新、依存パッケージの更新（vitest 5 / mermaid 12 / aws-cdk-lib 2.272 ほか）、SAML 認証時の `Amplify.configure` の多重呼び出しの防止、ユーザープール認証の `handleSignIn` の新しいシグネチャへの対応 | 衝突なしで自動マージできました。aws-cdk-lib の更新で ALB リスナーと ECS ScalableTarget にタグが付くようになったため、スナップショットを更新しました。`packages/web` は差分ゼロを維持しています |
| 2026-12-26 | PR #59, #68（`v1.3.4`〜`v1.3.5`） | ExApp の呼び出し先ホスト名のホワイトリスト `exAppInvokableHostnames` の追加（既定値は `[]` で、すべて拒否）、Node 24.24.0 への更新、依存パッケージの更新（aws-cdk-lib ^2.273.0（lockfile の実体は 2.278.0） / vite 8.3.8 / vitest 5.1 / zod 4.6.7 ほか） | `team-access-control.ts` と `デプロイ手順.md` で衝突し、どちらも閉域対応と upstream の追加の両方を残して解決しました。新しいテスト `tests/invariants/exapp-endpoint-allowlist-env.test.ts` は、閉域構成の必須パラメータに合わせて調整しました。スナップショットに差分はありません（追加された環境変数 `EXAPP_INVOKABLE_HOSTNAMES` はネストスタック側にあり、親スタックだけを固定するスナップショットには現れません）。`packages/web` は差分ゼロを維持しています。**AI アプリを使う環境では、デプロイ前に環境別の設定ファイルへ `exAppInvokableHostnames` を追記する必要があります** |

括弧内の `v1.3.0`〜`v1.3.5` は upstream の Git タグです。`package.json` の `version` は Git タグとは別に管理されていて、PR #43 で `1.3.12` になったあと、`v1.3.5` でも `1.3.12` のまま変わっていません。過去のコミットメッセージにある「PR #43 / v1.3.12」は、`package.json` の値を指しています。

## 関連ドキュメント

- [閉域ネットワーク対応の変更点](./閉域ネットワーク対応の変更点.md)：閉域対応で変更した AWS リソースとコードの全体像
- [デプロイ手順](./デプロイ手順.md)：パラメータの設定とデプロイ
- [オンプレミスからの名前解決設定](./オンプレミスからの名前解決設定.md)：ブラウザから直接呼び出すサービスの名前解決
- [リージョンとモデルの制約](./リージョンとモデルの制約.md)：国内リージョンで利用できるモデルと、画像生成を非表示にしている理由
