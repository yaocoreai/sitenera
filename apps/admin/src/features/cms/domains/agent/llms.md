# Domains and IndexNow

Use `/cms/domains` to manage site domains, languages, redirect behavior, and IndexNow configuration.

- List domains for the site and identify standalone domains and redirect or restore behavior. Capture the `domainId`, revision, and dependent site files before making changes.
- After creating or updating, reread the domain and check public URLs, locale prefixes, and redirect responses. A sort change can affect default-domain selection, so verify canonical URLs too.
- Configure IndexNow for the relevant domain and verification file. Find the verification file through the site file API and check its actual response on the target domain.
- Domain deletion affects public routes and domain-level files or injections. Check those references first and verify remaining public domains afterward.
