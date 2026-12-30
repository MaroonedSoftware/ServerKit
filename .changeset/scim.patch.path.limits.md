---
'@maroonedsoftware/scim': patch
---

Fix a denial of service in `applyScimPatch`: a crafted schema URN in a PATCH path, or in a key of a pathless value, could block the event loop for tens of seconds. URNs are now split in linear time, and a path or key longer than 512 characters, filter included, is refused with a 400 `invalidPath`.
