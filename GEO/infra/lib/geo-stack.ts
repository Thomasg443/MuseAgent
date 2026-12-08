import { existsSync } from "node:fs";
import { join } from "node:path";
import * as cdk from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

const GEO_DIR = join(__dirname, "..", "..");
const SITE_DIR = join(GEO_DIR, "out");

/**
 * LLM SEO auditor: static Next.js export in S3, served by CloudFront, with /api/* routed to a
 * Lambda function URL (the site analysis needs a server to fetch other sites and call Claude).
 */
export class GeoStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    if (!existsSync(join(SITE_DIR, "index.html"))) {
      throw new Error(`No static build at ${SITE_DIR}. Run \`npm run build\` in GEO/ first (or \`npm run deploy\` here).`);
    }

    // --- API ---------------------------------------------------------------
    const apiKeySecret = new secretsmanager.Secret(this, "AnthropicApiKey", {
      description: "Anthropic API key for the GEO auditor. Replace the generated placeholder with your sk-ant-... key.",
    });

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

    // --- Static site -------------------------------------------------------
    const siteBucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "GEO / LLM SEO auditor",
      defaultRootObject: "index.html",
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        compress: true,
      },
      additionalBehaviors: {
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

    new s3deploy.BucketDeployment(this, "DeploySite", {
      sources: [s3deploy.Source.asset(SITE_DIR)],
      destinationBucket: siteBucket,
      distribution,
      distributionPaths: ["/*"],
      memoryLimit: 512,
    });

    // --- Outputs -----------------------------------------------------------
    new cdk.CfnOutput(this, "SiteUrl", { value: `https://${distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, "SetApiKeyCommand", {
      value: `aws secretsmanager put-secret-value --secret-id ${apiKeySecret.secretName} --secret-string <your-anthropic-api-key>`,
    });
  }
}
