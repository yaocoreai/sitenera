export function renderPage() {
  return `<!doctype html>
<html>
  <head>
    <title>Sitenera</title>
    <link rel="icon" type="image/svg+xml" href="/sitenera.svg" />
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      html, body, #app { height: 100%; margin: 0; }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
    <script>
      const selectedModule = new URLSearchParams(location.search).get("module");
      if (selectedModule && !location.hash) history.replaceState(null, "", "#tag/" + encodeURIComponent(selectedModule));
      Scalar.createApiReference("#app", {
        url: "/openapi.json",
        layout: "modern",
        persistAuth: true,
        telemetry: false,
        defaultOpenFirstTag: false,
        orderRequiredPropertiesFirst: true,
        tagsSorter: "alpha",
        operationsSorter: "method",
        localization: {
          translations: {
            navigation: { introduction: "Overview" },
          },
        },
      });
    </script>
  </body>
</html>`;
}
