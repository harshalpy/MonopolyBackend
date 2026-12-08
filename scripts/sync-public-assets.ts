import { createReadStream } from "node:fs";
// Upload Frontend/public image assets to the public empiredeal bucket.
import { readdir } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { S3Client, PutObjectCommand, PutBucketCorsCommand } from "@aws-sdk/client-s3";

const ROOT = join(import.meta.dir, "../../Frontend/public");
const FOLDERS = ["achievements", "bots", "brand", "cards", "coins", "illustrations"] as const;
const MIME: Record<string, string> = {
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".gif": "image/gif",
};

const bucket = process.env.PUBLIC_ASSET_BUCKET ?? "empiredeal";
const endpoint = process.env.AWS_ENDPOINT_URL_S3;
const region = process.env.AWS_REGION;
const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

if (!endpoint || !region || !accessKeyId || !secretAccessKey) {
    throw new Error("Missing AWS_* env for Neon Object Storage");
}

// Locals so nested `main` keeps string types (env consts lose the guard narrowing).
const awsEndpoint = endpoint;
const awsRegion = region;
const awsAccessKeyId = accessKeyId;
const awsSecretAccessKey = secretAccessKey;

const s3 = new S3Client({
    endpoint: awsEndpoint,
    region: awsRegion,
    forcePathStyle: true,
    credentials: { accessKeyId: awsAccessKeyId, secretAccessKey: awsSecretAccessKey },
});

async function walk(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) files.push(...(await walk(path)));
        else if (MIME[extname(entry.name).toLowerCase()]) files.push(path);
    }
    return files;
}

function log(message: string) {
    process.stdout.write(`${message}\n`);
}

async function main() {
    try {
        await s3.send(
            new PutBucketCorsCommand({
                Bucket: bucket,
                CORSConfiguration: {
                    CORSRules: [
                        {
                            AllowedHeaders: ["*"],
                            AllowedMethods: ["GET", "HEAD"],
                            AllowedOrigins: ["*"],
                            ExposeHeaders: ["ETag", "Content-Length", "Content-Type"],
                            MaxAgeSeconds: 86400,
                        },
                    ],
                },
            })
        );
        log(`CORS ok on ${bucket}`);
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        log(`CORS skipped: ${detail}`);
    }

    const files: string[] = [];
    for (const folder of FOLDERS) files.push(...(await walk(join(ROOT, folder))));
    log(`Uploading ${files.length} files → ${bucket}`);

    let ok = 0;
    for (const file of files) {
        const key = relative(ROOT, file).split("\\").join("/");
        const contentType = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
        await s3.send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: key,
                Body: createReadStream(file),
                ContentType: contentType,
                CacheControl: "public, max-age=31536000, immutable",
            })
        );
        ok += 1;
        if (ok % 20 === 0 || ok === files.length) {
            log(`  ${ok}/${files.length} ${basename(file)}`);
        }
    }

    const base = `${awsEndpoint.replace(/\/$/, "")}/${bucket}`;
    log(`Done. Public base: ${base}`);
    log(`Sample: ${base}/cards/deck/money-3.webp`);
}

await main();
