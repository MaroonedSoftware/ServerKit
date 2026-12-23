---
'@maroonedsoftware/multipart': minor
---

Security: a multipart body that ends without its closing boundary no longer crashes the process. The file stream now always has an `'error'` listener, and the request is rejected with a 400.

- When a parse fails (client disconnect, limit exceeded, malformed body), open file streams are destroyed, so a handler's `pipeline()` rejects and can close and remove its partial file. Previously it waited forever.
- New `fieldsSize` limit on the total size of all field names and values, 10 MB by default (`MAX_FIELDS_SIZE`), rejecting with a 413. The old defaults let one request buffer about 1 GB. Requests with more than 10 MB of form fields must raise it.
- A parser error is now a 400 with the original error as its `cause`, and so is a content type without a boundary. Both used to surface as a 500.
