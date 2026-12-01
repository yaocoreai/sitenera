import * as React from "react";
import RcSlider, { type SliderCaptchaProps as SliderChallengeProps } from "rc-slider-captcha";

export type { SliderChallengeProps };

const themeStyle = {
  "--rcsc-primary": "var(--color-primary, #1f2a68)",
  "--rcsc-primary-light": "color-mix(in srgb, var(--color-primary, #1f2a68) 16%, transparent)",
  "--rcsc-error": "var(--color-danger, #c81d1d)",
  "--rcsc-error-light": "color-mix(in srgb, var(--color-danger, #c81d1d) 12%, transparent)",
  "--rcsc-success": "var(--color-success, #22c55e)",
  "--rcsc-success-light": "color-mix(in srgb, var(--color-success, #22c55e) 14%, transparent)",
  "--rcsc-border-color": "var(--color-hairline, #e5e5e5)",
  "--rcsc-bg-color": "color-mix(in srgb, var(--color-parchment, #f5f5f7) 55%, var(--color-background, #ffffff))",
  "--rcsc-text-color": "var(--color-muted, #737373)",
  "--rcsc-button-color": "var(--color-muted, #737373)",
  "--rcsc-button-hover-color": "#ffffff",
  "--rcsc-button-bg-color": "var(--color-background, #ffffff)",
  "--rcsc-panel-border-radius": "0.5rem",
  "--rcsc-control-border-radius": "0.5rem",
  "--rcsc-control-height": "2.75rem",
} as React.CSSProperties;

function SliderChallengeComponent({
  className,
  style,
  styles: partStyles,
  ...props
}: SliderChallengeProps) {
  const puzzleEdgeId = React.useId().replaceAll(":", "");
  const mergedStyles = {
    panel: {
      width: "100%",
      ...partStyles?.panel,
    },
    jigsaw: {
      width: "100%",
      ...partStyles?.jigsaw,
    },
    bgImg: {
      objectFit: "cover",
      ...partStyles?.bgImg,
    },
    puzzleImg: {
      filter: `url(#${puzzleEdgeId})`,
      ...partStyles?.puzzleImg,
    },
    control: {
      width: "100%",
      ...partStyles?.control,
    },
    indicator: {
      ...partStyles?.indicator,
    },
  } satisfies NonNullable<SliderChallengeProps["styles"]>;

  return (
    <div className={["cms-slider-challenge-root", className].filter(Boolean).join(" ")}>
      <svg className="cms-slider-challenge-edge" aria-hidden="true" focusable="false" width="0" height="0">
        <filter id={puzzleEdgeId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feMorphology in="SourceAlpha" operator="erode" radius="2" result="eroded" />
          <feComposite in="SourceAlpha" in2="eroded" operator="out" result="rim" />
          <feFlood floodColor="#ffffff" result="flood" />
          <feComposite in="flood" in2="rim" operator="in" result="stroke" />
          <feMerge>
            <feMergeNode in="SourceGraphic" />
            <feMergeNode in="stroke" />
          </feMerge>
        </filter>
      </svg>
      <RcSlider style={{ ...themeStyle, ...style }} styles={mergedStyles} {...props} />
    </div>
  );
}

export { SliderChallengeComponent as SliderChallenge };
