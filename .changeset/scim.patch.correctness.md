---
'@maroonedsoftware/scim': minor
---

Security: a PATCH with a very long dotted path no longer runs the process out of memory. A path of more than 10 segments is a 400 `invalidPath`.

`applyScimPatch` fixes:

- `remove` with a `value` removes only the listed elements. Entra ID removes group members this way, and it used to empty the group.
- Paths qualified by a schema URN (`urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department`) reach the extension attribute instead of creating a stray key. Paths used as the keys of a pathless operation work too.
- Attribute names of the bundled schemas are case-insensitive, and `"True"` / `"False"` are stored as booleans for boolean attributes, so `Active: "False"` deactivates the user.
- A value-path `add` that matches nothing creates the element the filter describes, and `remove` of a sub-attribute removes only that sub-attribute.
- `eq` and `ne` in value paths ignore case unless the attribute is `caseExact`.
- A malformed operation is a 400 instead of a 500.
