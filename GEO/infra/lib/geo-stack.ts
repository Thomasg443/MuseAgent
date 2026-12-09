import { existsSync } from "node:fs";
import { join } from "node:path";
import * as cdk from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as targets from "aws-cdk-lib/aws-route53-targets";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

const GEO_DIR = join(__dirname, "..", "..");
const SITE_DIR = join(GEO_DIR, "out");
const ANTHROPIC_SECRET_ARN = "arn:aws:secretsmanager:us-east-1:995367742737:secret:edmtrack/anthropic-api-key-AbtOhg";
// Registered in Route 53, which created the hosted zone. The stack must stay in us-east-1,
// where CloudFront requires its certificate to be.
const DOMAIN = "neuralocus.com";
const HOSTED_ZONE_ID = "Z003481219GK38T05D1JK";

/**
 * LLM SEO auditor: static Next.js export in S3, served by CloudFront, with /api/* routed to a
 * Lambda function URL (the site analysis needs a server to fetch other sites and call Claude).
 * Sign-in uses a Cognito user pool with its hosted login page. Signed-in users see their own probe runs,
 * stored in a private reports bucket, on /dashboard. Served at neuralocus.com.
 */
export class GeoStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    if (!existsSync(join(SITE_DIR, "index.html"))) {
      throw new Error(`No static build at ${SITE_DIR}. Run \`npm run build\` in GEO/ first (or \`npm run deploy\` here).`);
    }

    // --- API ---------------------------------------------------------------
    // Existing secret (plain-string sk-ant-... key), managed outside this stack.
    const apiKeySecret = secretsmanager.Secret.fromSecretCompleteArn(this, "AnthropicApiKey", ANTHROPIC_SECRET_ARN);

    const analyzeFn = new NodejsFunction(this, "AnalyzeFunction", {
      entry: join(GEO_DIR, "lambda", "analyze.ts"),
      projectRoot: GEO_DIR,
      depsLockFilePath: join(GEO_DIR, "package-lock.json"),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      // CloudFront waits at most 60s for the origin by default, so stay just under that.
      timeout: cdk.Duration.seconds(58),
      environment: {
        ANTHROPIC_SECRET_ARN: apiKeySecret.secretArn,
        NODE_OPTIONS: "--enable-source-maps",
      },
      bundling: {
        format: OutputFormat.ESM,
        target: "node22",
        mainFields: ["module", "main"],
        minify: true,
        sourceMap: true,
        externalModules: ["@aws-sdk/*"],
        // Some bundled CommonJS dependencies call require(); give them one in ESM output.
        banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
      },
      logGroup: new logs.LogGroup(this, "AnalyzeLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
    apiKeySecret.grantRead(analyzeFn);

    // Only CloudFront can call the function URL (signed with origin access control).
    const analyzeUrl = analyzeFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });

    // --- Sign-in (Cognito) -------------------------------------------------
    // Hosted login page + a public app client using the authorization code flow with PKCE.
    const siteUrl = `https://${DOMAIN}`;
    // Sign-in returns to whichever origin started it, so every address the site answers on is allowed.
    // (Not the *.cloudfront.net address: referencing the distribution here would make a dependency cycle.)
    const signInUrls = [`https://${DOMAIN}/`, `https://www.${DOMAIN}/`, "http://localhost:3000/"];

    const userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: "geo-users",
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: { minLength: 10, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const userPoolDomain = userPool.addDomain("LoginDomain", {
      // Must be globally unique across AWS; the account id keeps it that way.
      cognitoDomain: { domainPrefix: `geo-login-${this.account}` },
    });

    const userPoolClient = userPool.addClient("WebClient", {
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: signInUrls,
        logoutUrls: signInUrls,
      },
      preventUserExistenceErrors: true,
    });

    // Match the hosted login page to the site's colors.
    new cognito.CfnUserPoolUICustomizationAttachment(this, "LoginStyle", {
      userPoolId: userPool.userPoolId,
      clientId: userPoolClient.userPoolClientId,
      css: [
        ".banner-customizable { background-color: #173D35; }",
        ".submitButton-customizable { background-color: #173D35; border-color: #173D35; }",
        ".submitButton-customizable:hover { background-color: #0E2A24; border-color: #0E2A24; }",
        ".inputField-customizable:focus { border-color: #173D35; }",
      ].join(" "),
    }).node.addDependency(userPoolDomain);

    // --- Reports (probe runs per user) ------------------------------------
    // Uploaded by scripts/upload-run.ts under users/<cognito sub>/; read back by the signed-in owner only.
    const reportsBucket = new s3.Bucket(this, "ReportsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const reportsFn = new NodejsFunction(this, "ReportsFunction", {
      entry: join(GEO_DIR, "lambda", "reports.ts"),
      projectRoot: GEO_DIR,
      depsLockFilePath: join(GEO_DIR, "package-lock.json"),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: cdk.Duration.seconds(20),
      environment: {
        REPORTS_BUCKET: reportsBucket.bucketName,
        USER_POOL_ID: userPool.userPoolId,
        USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
        NODE_OPTIONS: "--enable-source-maps",
      },
      bundling: {
        format: OutputFormat.ESM,
        target: "node22",
        mainFields: ["module", "main"],
        minify: true,
        sourceMap: true,
        externalModules: ["@aws-sdk/*"],
      },
      logGroup: new logs.LogGroup(this, "ReportsLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
    reportsBucket.grantRead(reportsFn);
    const reportsUrl = reportsFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });

    // --- Static site -------------------------------------------------------
    const siteBucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", {
      hostedZoneId: HOSTED_ZONE_ID,
      zoneName: DOMAIN,
    });
    const domainNames = [DOMAIN, `www.${DOMAIN}`];
    const certificate = new acm.Certificate(this, "SiteCertificate", {
      domainName: DOMAIN,
      subjectAlternativeNames: [`www.${DOMAIN}`],
      validation: acm.CertificateValidation.fromDns(zone),
    });

    // The static export writes /dashboard as dashboard.html, so serve extensionless paths from their .html file.
    const prettyUrls = new cloudfront.Function(this, "PrettyUrls", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        [
          "function handler(event) {",
          "  var request = event.request;",
          "  var uri = request.uri;",
          "  if (uri !== '/' && uri.indexOf('.') === -1) request.uri = uri.replace(/\\/$/, '') + '.html';",
          "  return request;",
          "}",
        ].join("\n"),
      ),
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "NeuraLocus / LLM SEO auditor",
      domainNames,
      certificate,
      defaultRootObject: "index.html",
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        compress: true,
        functionAssociations: [{ function: prettyUrls, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      // Listed first so it matches before /api/*.
      additionalBehaviors: {
        "/api/reports": {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(reportsUrl),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
        "/api/*": {
          origin: origins.FunctionUrlOrigin.withOriginAccessControl(analyzeUrl, {
            readTimeout: cdk.Duration.seconds(60),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
      errorResponses: [
        // S3 returns 403 for missing keys when the bucket isn't listable.
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: cdk.Duration.minutes(5) },
        { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: cdk.Duration.minutes(5) },
      ],
    });

    for (const [i, recordName] of domainNames.entries()) {
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution));
      new route53.ARecord(this, `AliasA${i}`, { zone, recordName, target });
      new route53.AaaaRecord(this, `AliasAaaa${i}`, { zone, recordName, target });
    }

    new s3deploy.BucketDeployment(this, "DeploySite", {
      sources: [
        s3deploy.Source.asset(SITE_DIR),
        // Read by the browser at runtime, since these values only exist after deploy.
        s3deploy.Source.jsonData("config.json", {
          authDomain: userPoolDomain.baseUrl(),
          clientId: userPoolClient.userPoolClientId,
        }),
      ],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
      memoryLimit: 512,
    });

    // --- Outputs -----------------------------------------------------------
    new cdk.CfnOutput(this, "SiteUrl", { value: siteUrl });
    new cdk.CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new cdk.CfnOutput(this, "AuthDomain", { value: userPoolDomain.baseUrl() });
    new cdk.CfnOutput(this, "UserPoolClientId", { value: userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, "ReportsBucketName", { value: reportsBucket.bucketName });
  }
}
