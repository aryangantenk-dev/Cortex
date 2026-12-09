import type { Transition } from "framer-motion";

/**
 * GPU-accelerated motion tokens (strictly `transform` and `opacity`).
 * Never animate `height`, `max-height`, `margin`, `padding`, or `box-shadow`.
 */
export const EASE_ENTER: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const EASE_DRAWER: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const TRANSITION_ENTER: Transition = {
  duration: 0.22,
  ease: EASE_ENTER,
};

export const TRANSITION_STEP: Transition = {
  duration: 0.2,
  ease: EASE_ENTER,
};

export const TRANSITION_SLIDE: Transition = {
  duration: 0.24,
  ease: EASE_OUT,
};

export const TRANSITION_FAST: Transition = {
  duration: 0.18,
  ease: EASE_ENTER,
};

export const TRANSITION_UI: Transition = {
  duration: 0.22,
  ease: EASE_ENTER,
};

export const TRANSITION_PANEL: Transition = {
  duration: 0.24,
  ease: EASE_OUT,
};

export const TRANSITION_ACCORDION: Transition = {
  duration: 0.22,
  ease: EASE_ENTER,
};

/**
 * Subtle, non-bouncy spring for segmented controls (layoutId).
 */
export const SPRING_SEGMENT: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 38,
  mass: 0.85,
};

export const SPRING_DRAWER: Transition = {
  type: "spring",
  duration: 0.24,
  bounce: 0,
};
