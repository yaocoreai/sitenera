import * as React from "react";
import RcSlider, { type SliderCaptchaProps as SliderChallengeProps } from "rc-slider-captcha";

import stylesModule from "./slider-challenge.module.css";

import { cn } from "@admin/common/utils/style";

export type { SliderChallengeProps };

function SliderChallengeComponent({
  className,
  style,
  styles,
  ...props
}: SliderChallengeProps) {
  const puzzleEdgeId = React.useId().replaceAll(":", "");
  const themeStyle: React.CSSProperties = {
    "--rcsc-primary": "hsl(var(--primary))",
    "--rcsc-primary-light": "hsl(var(--primary) / 0.16)",
    "--rcsc-error": "hsl(var(--destructive))",
    "--rcsc-error-light": "hsl(var(--destructive) / 0.12)",
    "--rcsc-success": "hsl(var(--success))",
    "--rcsc-success-light": "hsl(var(--success) / 0.14)",
    "--rcsc-border-color": "hsl(var(--border))",
    "--rcsc-bg-color": "hsl(var(--muted) / 0.55)",
    "--rcsc-text-color": "hsl(var(--muted-foreground))",
    "--rcsc-button-color": "hsl(var(--muted-foreground))",
    "--rcsc-button-hover-color": "hsl(var(--primary-foreground))",
    "--rcsc-button-bg-color": "hsl(var(--background))",
    "--rcsc-panel-border-radius": "calc(var(--radius) + 2px)",
    "--rcsc-control-border-radius": "var(--radius)",
    "--rcsc-control-height": "2.75rem",
    ...style,
  } as React.CSSProperties;

  const mergedStyles = {
    panel: {
      width: "100%",
      ...styles?.panel,
    },
    jigsaw: {
      width: "100%",
      ...styles?.jigsaw,
    },
    bgImg: {
      objectFit: "cover",
      ...styles?.bgImg,
    },
    puzzleImg: {
      filter: `url(#${puzzleEdgeId})`,
      ...styles?.puzzleImg,
    },
    control: {
      width: "100%",
      ...styles?.control,
    },
    indicator: {
      ...styles?.indicator,
    },
  } satisfies NonNullable<SliderChallengeProps["styles"]>;

  return (
    <div className={cn(stylesModule.root, "w-full", className)}>
      <svg className={stylesModule.edge} aria-hidden="true" focusable="false" width="0" height="0">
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
      <RcSlider style={themeStyle} styles={mergedStyles} {...props} />
    </div>
  );
}

export { SliderChallengeComponent as SliderChallenge };
