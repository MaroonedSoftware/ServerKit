import { IncomingMessage } from 'node:http';
import { ServerkitError, httpError } from '@maroonedsoftware/errors';
import { BusboyWrapper } from './busboy.wrapper.js';
import { FileHandler, MultipartData } from './types.js';
import { MultipartLimits } from './types.js';

/**
 * Default maximum file size enforced by `MultipartBody` when the caller does not
 * override the `fileSize` limit. Currently 20 MB. Exported so consumers can
 * compose larger limits without having to redeclare the magic number.
 */
export const MAX_FILE_SIZE = 20 * 1024 * 1024;

/**
 * Default maximum number of non-file form fields enforced by `MultipartBody` when the
 * caller does not override the `fields` limit. Busboy otherwise leaves this at `Infinity`,
 * allowing a field flood to exhaust memory. Exported so consumers can compose their own limits.
 */
export const MAX_FIELDS = 1000;

/**
 * Default maximum number of parts (fields + files) enforced by `MultipartBody` when the
 * caller does not override the `parts` limit. Set slightly above {@link MAX_FIELDS} to leave
 * headroom for file parts. Busboy otherwise leaves this at `Infinity`.
 */
export const MAX_PARTS = 1010;

/**
 * Default maximum total size, in bytes, of all field names and values in one request,
 * enforced by `MultipartBody` when neither the instance nor the call sets `fieldsSize`.
 * Currently 10 MB. Fields are held in memory, so without it {@link MAX_FIELDS} fields of
 * 1 MB each (busboy's `fieldSize` default) would buffer about 1 GB.
 */
export const MAX_FIELDS_SIZE = 10 * 1024 * 1024;

/**
 * High-level API for parsing multipart/form-data request bodies.
 *
 * This class provides a simple interface for handling file uploads and form fields
 * from HTTP requests. It wraps the lower-level BusboyWrapper with sensible defaults
 * and allows per-request limit overrides.
 *
 * @example
 * ```typescript
 * import { IncomingMessage } from 'node:http';
 * import { MultipartBody } from '@maroonedsoftware/multipart';
 *
 * async function handleRequest(req: IncomingMessage) {
 *   const multipart = new MultipartBody(req);
 *
 *   const fields = await multipart.parse(async (fieldname, stream, filename) => {
 *     // Save the file
 *     await pipeline(stream, fs.createWriteStream(`./uploads/${filename}`));
 *   });
 *
 *   // Access form fields
 *   const description = fields.get('description');
 * }
 * ```
 */
export class MultipartBody {
  /**
   * Creates a new MultipartBody instance.
   *
   * @param req - The incoming HTTP request containing multipart data
   * @param _limits - Default limits applied to all parse operations.
   *                  Defaults to 1 file, a 20MB file size limit, {@link MAX_FIELDS} fields,
   *                  and {@link MAX_PARTS} parts so a field/parts flood cannot exhaust memory.
   *                  `fieldsSize` falls back to {@link MAX_FIELDS_SIZE} even when other limits are given.
   */
  /** Guards against `parse()` being invoked more than once on the same instance. */
  private parseCalled = false;

  constructor(
    private readonly req: IncomingMessage,
    private readonly _limits: MultipartLimits = {
      files: 1,
      fileSize: MAX_FILE_SIZE,
      fields: MAX_FIELDS,
      parts: MAX_PARTS,
    },
  ) {}

  /**
   * Parses the multipart request body and processes any file uploads.
   *
   * @param fileHandler - A callback function invoked for each file in the request.
   *                      The callback receives the field name, file stream, filename,
   *                      encoding, and MIME type. It should return a promise that
   *                      resolves when the file has been fully processed.
   * @param limits - Optional per-request limits that override the instance defaults.
   *                 These are merged with the default limits (per-request takes precedence).
   * @returns A promise that resolves to a Map containing all parsed fields and files.
   *          Field names are keys, and values are either a single MultipartData object
   *          or an array if multiple values were submitted for the same field name.
   *
   * @throws {HttpError} 413 if a configured limit (parts, files, fields, total field size, file size) is exceeded.
   * @throws {HttpError} 400 if the body is malformed, or the client disconnects before it completes.
   * @throws {ServerkitError} synchronously if `parse()` is called more than once on the
   *                          same instance — the request body can only be consumed once.
   *
   * @example
   * ```typescript
   * // Parse with custom file size limit for this request
   * const fields = await multipart.parse(
   *   async (fieldname, stream, filename) => {
   *     await saveFile(stream, filename);
   *   },
   *   { fileSize: 50 * 1024 * 1024 } // 50MB for this request
   * );
   * ```
   */
  parse(fileHandler: FileHandler, limits?: MultipartLimits): Promise<Map<string, MultipartData | MultipartData[]>> {
    if (this.parseCalled) {
      throw new ServerkitError('MultipartBody.parse() may only be called once per request — the body has already been consumed');
    }
    this.parseCalled = true;

    const merged = { ...this._limits, ...limits };
    let busboy: BusboyWrapper;
    try {
      busboy = new BusboyWrapper(this.req, { ...merged, fieldsSize: merged.fieldsSize ?? MAX_FIELDS_SIZE });
    } catch (error) {
      // Busboy refuses the headers, most often a content type without a boundary.
      return Promise.reject(
        httpError(400)
          .withCause(error as Error)
          .withInternalDetails({ reason: 'unusable multipart headers' }),
      );
    }

    return busboy.parse(fileHandler);
  }
}
