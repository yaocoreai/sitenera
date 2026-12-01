export const adminPasswordResetScene = "admin-password";

export const publicChallengeScenes = Object.freeze([
  "admin-login",
  "member-login",
  "survey-submit",
  "comment-create",
  "admin-email",
  "member-email",
  adminPasswordResetScene,
] as const);

const publicChallengeSceneSet = new Set<string>(publicChallengeScenes);

export function isPublicChallengeScene(scene: string) {
  return publicChallengeSceneSet.has(scene);
}
