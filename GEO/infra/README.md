# GEO infrastructure (AWS CDK)

Deploys the GEO auditor as:

```
                    ┌─► S3 bucket (private, OAC)      static Next.js export from ../out
Browser ─► CloudFront
                    └─► /api/*  Lambda function URL   ../lambda/analyze.ts
                         (IAM auth, OAC-signed)       └─► Secrets Manager (Anthropic API key)
```

The site itself is static, but the analysis has to run server-side: it fetches other websites (which a
browser can't do because of CORS) and calls Claude with a secret API key. So `/api/*` goes to a Lambda.
The function URL only accepts requests signed by CloudFront, so it can't be called directly.

## Deploy

Prerequisites: AWS credentials configured, and the account/region bootstrapped once with
`npx cdk bootstrap`.

```sh
cd .. && npm install && cd infra
npm install
npm run deploy          # builds ../out, then cdk deploy
```

The Lambda reads the Anthropic API key from the existing Secrets Manager secret
`edmtrack/anthropic-api-key` (ARN set in `lib/geo-stack.ts`; plain-string `sk-ant-...` value).
To rotate the key, update that secret:

```sh
aws secretsmanager put-secret-value --secret-id edmtrack/anthropic-api-key --secret-string sk-ant-...
```

A new key is picked up on the Lambda's next cold start; to force it, redeploy or update the
function configuration. If the secret can't be read, the app returns rule-based recommendations.

Other commands: `npm run synth`, `npm run diff`, `npm run destroy`.

## Sign-in (Cognito)

The stack creates a Cognito user pool (`geo-users`, email sign-in, self sign-up on), a hosted login
page at `https://geo-login-<account>.auth.<region>.amazoncognito.com`, and a public app client using the
authorization code flow with PKCE. Callback and sign-out URLs are `https://neuralocus.com/`,
`https://www.neuralocus.com/`, the CloudFront URL and `http://localhost:3000/`.

## Domain

The site is served at `neuralocus.com` and `www.neuralocus.com`. The domain is registered in Route 53,
whose hosted zone the stack uses for the certificate's DNS validation and the alias records.

The deploy writes `/config.json` (login domain + client id) next to the site; the browser reads it at
runtime, so the static build doesn't need these values. The **Sign in** button only appears when
`config.json` loads.

- **Create your own account:** use *Sign in → Sign up* on the site, or
  `aws cognito-idp admin-create-user --user-pool-id <UserPoolId> --username you@example.com`.
- **Invite-only:** set `selfSignUpEnabled: false` in `lib/geo-stack.ts`.
- **Local dev:** copy the deployed values into `../public/config.json`
  (`{"authDomain": "<AuthDomain output>", "clientId": "<UserPoolClientId output>"}`).
- The user pool is retained if the stack is destroyed, so accounts aren't lost by accident.

## Notes

- **OneDrive:** if `cdk synth`/`deploy` fails with `EPERM: operation not permitted, rename ... cdk.out`,
  OneDrive is locking the output folder. Pass an output dir outside OneDrive, e.g.
  `npx cdk deploy --output %TEMP%\geo-cdk.out`.
- **Timeouts:** CloudFront waits up to 60s for the Lambda (its default maximum), so the function
  timeout is 58s. Requesting a CloudFront quota increase allows longer origin timeouts.
- **Cost control:** the API is public and each analysis makes a Claude call. Consider adding AWS WAF with a
  rate-based rule on the distribution, or reserved concurrency on the function, before sharing widely.
- **Custom domain:** add an ACM certificate (in us-east-1) and `domainNames` on the distribution.
