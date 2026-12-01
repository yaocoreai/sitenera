# CMS asset library

Use `/cms/assets` to manage business assets and directories. CMS asset references link to underlying object storage. Business fields usually store an asset reference and ID.

1. List providers before browsing by driver, directory, or asset type. When resolving references in bulk, record their actual types and IDs.
2. Request an upload ticket, then send the file or parts directly using the ticket URL, HTTP method, and headers. Complete the upload if required and register the CMS asset. See [Storage](/llms/storage.txt).
3. Underlying storage assets and extension assets are maintained independently. Read the existing record before changing its title, directory, or metadata.
4. Check page, file, and form references before deleting an asset or directory. After writing, resolve the asset ID and check the resulting public URL.
