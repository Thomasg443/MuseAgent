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

Then store your Anthropic API key (the command is also printed as the `SetApiKeyCommand` output):

```sh
aws secretsmanager put-secret-value --secret-id <secret-name> --secret-string sk-ant-...
```

Until the key is set, the app returns rule-based recommendations. A new key is picked up on the
Lambda's next cold start; to force it, redeploy or update the function configuration.

Other commands: `npm run synth`, `npm run diff`, `npm run destroy`.

## Notes

- **OneDrive:** if `cdk synth`/`deploy` fails with `EPERM: operation not permitted, rename ... cdk.out`,
  OneDrive is locking the output folder. Pass an output dir outside OneDrive, e.g.
  `npx cdk deploy --output %TEMP%\geo-cdk.out`.
- **Timeouts:** CloudFront waits up to 60s for the Lambda (its default maximum), so the function
  timeout is 58s. Requesting a CloudFront quota increase allows longer origin timeouts.
- **Cost control:** the API is public and each analysis makes a Claude call. Consider adding AWS WAF with a
  rate-based rule on the distribution, or reserved concurrency on the function, before sharing widely.
- **Custom domain:** add an ACM certificate (in us-east-1) and `domainNames` on the distribution.
