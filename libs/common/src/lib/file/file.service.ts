import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  ObjectCannedACL,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { TMLogger } from "../util/tm-logger";
import { ConfigService } from "@nestjs/config";
import fs from "fs";
import { Dictionary } from "lodash";
import { parse } from "csv";
import { NodeJsClient } from "@smithy/types";
import { Injectable } from "@nestjs/common";
import { posix } from "node:path";
import Stream, { PassThrough } from "node:stream";

export type CsvRowInfo = {
  /** Row number as shown in a spreadsheet: starts at 1 with the header row, and counts blank lines. */
  rowNumber: number;

  columnNames: string[];
};

export type CsvRowCallback = (row: Dictionary<string>, info: CsvRowInfo) => void | Promise<void>;

const PRESIGNED_URL_TIMEOUT = 3600; // 1 hour

export type PresignedUrlOptions = {
  asAttachment?: boolean;
};

const encodeRfc5987 = (value: string) =>
  encodeURIComponent(value).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

const attachmentDisposition = (key: string) => `attachment; filename*=UTF-8''${encodeRfc5987(posix.basename(key))}`;

export const parseCsvStream = async (stream: Stream, onRow: CsvRowCallback) => {
  const parser = parse({ columns: true, skipEmptyLines: true, trim: true, bom: true, info: true });
  for await (const { record, info } of stream.pipe(parser)) {
    await onRow(record, {
      // The parser counts neither the header nor the skipped blank lines as records.
      rowNumber: info.records + info.empty_lines + 1,
      columnNames: info.columns.map(({ name }: { name: string }) => name)
    });
  }
};

@Injectable()
export class FileService {
  private readonly logger = new TMLogger(FileService.name);
  private readonly s3: NodeJsClient<S3Client>;

  constructor(configService: ConfigService) {
    const endpoint = configService.get<string>("AWS_ENDPOINT");
    this.s3 = new S3Client({
      endpoint,
      region: configService.get<string>("AWS_REGION"),
      credentials: {
        accessKeyId: configService.get<string>("AWS_ACCESS_KEY_ID") ?? "",
        secretAccessKey: configService.get<string>("AWS_SECRET_ACCESS_KEY") ?? ""
      },
      // required for local dev when accessing the minio docker container
      forcePathStyle: (endpoint ?? "").includes("localhost") ? true : undefined
    }) as NodeJsClient<S3Client>;
  }

  async uploadFile(
    buffer: Buffer<ArrayBufferLike>,
    bucket: string,
    path: string,
    mimetype: string,
    acl: ObjectCannedACL = "public-read"
  ) {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: path,
        Body: buffer,
        ContentType: mimetype,
        ACL: acl
      })
    );
    this.logger.log(`Uploaded ${bucket}/${path} to S3`);
  }

  async uploadStream(
    bucket: string,
    key: string,
    mimeType: string,
    writer: (stream: NodeJS.WritableStream) => void | Promise<void>
  ) {
    const stream = new PassThrough();
    const upload = new Upload({
      client: this.s3,
      params: {
        Bucket: bucket,
        Key: key,
        Body: stream,
        ContentType: mimeType
      }
    });

    const writerResult = writer(stream);
    await upload.done();

    // If the writer threw an error, we want that to surface in this method
    await writerResult;
  }

  async copyRemoteFile(bucket: string, fromPath: string, toPath: string, mimeType?: string) {
    try {
      await this.s3.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: toPath,
          CopySource: `${bucket}/${fromPath}`,
          ContentType: mimeType,
          ACL: "public-read"
        })
      );
      this.logger.log(`Copied ${fromPath} to ${toPath} in S3 bucket ${bucket}.`);
    } catch (error) {
      this.logger.error(`Error copying file from ${fromPath} to ${toPath} in S3 bucket ${bucket} [${error}]`);
    }
  }

  async remoteFileExists(bucket: string, key: string) {
    try {
      await this.s3.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key
        })
      );
      return true; // the request is successful only if the object exists.
    } catch (error) {
      if (!(error instanceof NotFound)) {
        this.logger.error(`Error getting object head ${bucket}/${key} [${error}]`);
      }
      return false;
    }
  }

  async generatePresignedUrl(bucket: string, key: string, { asAttachment = false }: PresignedUrlOptions = {}) {
    return await getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: asAttachment ? attachmentDisposition(key) : undefined
      }),
      { expiresIn: PRESIGNED_URL_TIMEOUT }
    );
  }

  async deleteRemoteFile(bucket: string, key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    this.logger.log(`Deleted ${bucket}/${key} from S3`);
  }

  /**
   * Read a CSV file. If bucket is not provided, the file path is expected to be on the local file
   * system (useful for local REPL testing - should not be used in AWS).
   *
   * When the promise returned from this method resolves, the CSV file has been fully processed.
   */
  /* istanbul ignore next */
  async parseCsv(onRow: CsvRowCallback, path: string, bucket?: string) {
    const stream = bucket == null ? fs.createReadStream(path) : await this.readRemoteFile(bucket, path);
    if (stream == null) {
      throw new Error(`No stream found [path=${path}, bucket=${bucket}]`);
    }

    await parseCsvStream(stream, onRow);
  }

  /* istanbul ignore next */
  async readRemoteFile(bucket: string, path: string) {
    const response = await this.s3.send(new GetObjectCommand({ Bucket: bucket, Key: path }));
    if (response.Body == null) throw new Error(`No stream found [path=${path}, bucket=${bucket}]`);
    return response.Body;
  }
}
