const messages = [
  ["\u5411\u53f3\u62d6\u52a8\u6ed1\u5757\u586b\u5145\u62fc\u56fe", "Slide to complete the puzzle"],
  ["\u52a0\u8f7d\u4e2d...", "Loading..."],
  ["\u52a0\u8f7d\u5931\u8d25\uff0c\u70b9\u51fb\u91cd\u8bd5", "Could not load. Click to retry."],
  ["\\u5931\\u8D25\\u8FC7\\u591A\\uFF0C\\u70B9\\u51FB\\u91CD\\u8BD5", "Too many attempts. Click to retry."],
  [" \u6216 ", " or "],
];

/** @returns {import("vite").Plugin} */
export function sliderCaptchaEnglish() {
  return {
    name: "slider-captcha-english",
    apply: "build",
    enforce: "pre",
    transform(source, id) {
      if (!/[/\\]rc-slider-captcha[/\\]dist[/\\]index\.(?:esm|cjs)\.js$/.test(id)) return;
      for (const [original, english] of messages) source = source.replaceAll(original, english);
      return { code: source, map: null };
    },
  };
}
