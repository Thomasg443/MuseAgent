#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { GeoStack } from "../lib/geo-stack";

const app = new cdk.App();

new GeoStack(app, "GeoStack", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
});
