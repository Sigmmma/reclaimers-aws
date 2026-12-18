import {
  aws_s3 as s3,
  aws_codebuild as cb,
  aws_cloudfront as cf, 
  aws_iam as iam,
  aws_certificatemanager as acm,
  aws_cloudfront_origins as cfo,
  Stack, Duration, StackProps, App
} from "aws-cdk-lib";

const CACHE_TTL_MINUTES = 120;

/* Implements the c20 wiki website, including its automated build from source.
 */
export class WikiStack extends Stack {
  readonly cdn: cf.Distribution;

  constructor(app: App, id: string, cert: acm.Certificate, stackProps: StackProps) {
    super(app, id, stackProps);

    //this S3 bucket stores the built version of the wiki
    const wikiBucket = new s3.Bucket(this, "Bucket", {
      bucketName: "reclaimers-wiki-files-2",
      websiteIndexDocument: "index.html",
      websiteErrorDocument: "404/index.html",
      publicReadAccess: true,
      blockPublicAccess: {
        blockPublicPolicy: false,
        blockPublicAcls: false,
        ignorePublicAcls: false,
        restrictPublicBuckets: false,
      },
    });

    //cache for expensive build files (e.g. computationally, external bandwidth)
    const buildCache = new s3.Bucket(this, "BuildCache", {
      bucketName: "reclaimers-wiki-build-cache-2",
    });

    const build = new cb.Project(this, "Build", {
      projectName: "wiki-build",
      timeout: Duration.minutes(10),
      environment: {
        buildImage: cb.LinuxBuildImage.STANDARD_5_0,
        computeType: cb.ComputeType.SMALL,
      },
      description: "Automatically builds and deploys the wiki to S3",
      cache: cb.Cache.bucket(buildCache),
      source: cb.Source.gitHub({
        owner: "Sigmmma",
        repo: "c20",
        cloneDepth: 1,
        webhookFilters: [
          cb.FilterGroup.inEventOf(cb.EventAction.PUSH).andHeadRefIs("refs/heads/master"),
          cb.FilterGroup.inEventOf(cb.EventAction.PULL_REQUEST_MERGED).andHeadRefIs("refs/heads/master"),
        ],
      }),
      badge: true,
    });

    //the wiki build needs permission to sync build inputs and output to our S3 buckets
    wikiBucket.grantReadWrite(build);
    buildCache.grantReadWrite(build);
    //and it needs to be able to use PutBucketWebsite to write redirects
    build.role?.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ["s3:PutBucketWebsite"],
      resources: [wikiBucket.bucketArn],
    }));

    //this CDN distro fronts our wiki bucket to add cache + TLS layer
    this.cdn = new cf.Distribution(this, "Cdn", {
      certificate: cert,
      //cloudfront will allow requests for these domains (CNAMES) in addition to its default
      domainNames: [
        "c20.reclaimers.net",
        "www.reclaimers.net",
        "test.reclaimers.net",
        "reclaimers.net",
      ],
      //serve from NA+Europe (cheapest)
      priceClass: cf.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        cachePolicy: new cf.CachePolicy(this, "Cache", {
          cachePolicyName: "c20-ttl-policy",
          defaultTtl: Duration.minutes(CACHE_TTL_MINUTES)
        }),
        viewerProtocolPolicy: cf.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        origin: new cfo.S3StaticWebsiteOrigin(wikiBucket),
      }
    });
  }
}
