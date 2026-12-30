---
'@maroonedsoftware/servercore': minor
'@maroonedsoftware/koa': minor
'@maroonedsoftware/fastify': minor
---

A request body that cannot be read is answered with the status that says why. Every such failure used to be a 422.

**Default change:** a body past its parser's `limit` is a 413, an unsupported `Content-Encoding` a 415, and a body cut short or not matching its `Content-Length` a 400. A body that was read but could not be parsed is still a 422 (or the parser's own 400). A client or test that checks for a 422 on an oversized body needs the 413.
