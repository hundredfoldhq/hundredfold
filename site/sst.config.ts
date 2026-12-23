/// <reference path="./.sst/platform/config.d.ts" />

// Hosts the site on AWS (S3 behind CloudFront) under a domain in Cloudflare DNS. See README.md, "Deploy to AWS".
export default $config({
  app(input) {
    const production = input.stage === 'production'
    return {
      name: 'hundredfold-site',
      home: 'aws',
      version: '4.17.2',
      removal: production ? 'retain' : 'remove',
      protect: production,
      providers: { aws: { region: 'eu-west-2' }, cloudflare: '6.15.0' },
    }
  },
  async run() {
    const domain = process.env.SITE_DOMAIN
    if (!domain) throw new Error('Set SITE_DOMAIN to the host name to serve the site from, e.g. docs.example.com')

    // CloudFront fetches the 404 page without running SST's routing function, so it goes to the distribution's default origin.
    // SST leaves a placeholder there, and every missing page would be a 502. Make it the bucket the site is in.
    const bucket = new sst.aws.Bucket('Files', { access: 'cloudfront' })
    const access = new aws.cloudfront.OriginAccessControl('FilesAccess', {
      originAccessControlOriginType: 's3',
      signingBehavior: 'always',
      signingProtocol: 'sigv4',
    })

    const site = new sst.aws.StaticSite('Site', {
      build: { command: 'pnpm site:build', output: '.vitepress/dist' },
      environment: { SITE_BASE: '/', SITE_ORIGIN: `https://${domain}` },
      domain: {
        name: domain,
        // SST would also manage CAA records on the parent domain, which other sites share, and could delete them with this
        // stack. If the parent domain has CAA records, one of them must already allow amazonaws.com.
        dns: { ...sst.cloudflare.dns(), createCaa: () => undefined },
      },
      errorPage: '404.html',
      assets: {
        bucket: bucket.name,
        // Later entries win. Only assets/ has a content hash in its file names.
        fileOptions: [
          { files: '**', cacheControl: 'public,max-age=3600' },
          { files: 'assets/**', cacheControl: 'public,max-age=31536000,immutable' },
          // SST does not know this extension and would send it as application/octet-stream.
          { files: 'assets/**/*.webm', cacheControl: 'public,max-age=31536000,immutable', contentType: 'video/webm' },
          { files: ['**/*.html', 'hashmap.json'], cacheControl: 'public,max-age=0,must-revalidate' },
        ],
      },
      transform: {
        cdn: (args) => {
          args.origins = [
            { originId: 'default', domainName: bucket.nodes.bucket.bucketRegionalDomainName, originAccessControlId: access.id },
          ]
        },
      },
    })

    return { url: site.url }
  },
})
