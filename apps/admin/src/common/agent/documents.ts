export type AgentGuide<Slug extends string = string> = Readonly<{
  slug: Slug
  title: string
  summary: string
  instructions?: string
  source: string
  contracts: readonly string[]
}>

export function defineAgentGuide<const Slug extends string>(
  slug: Slug,
  definition: Omit<AgentGuide<Slug>, "slug">,
): AgentGuide<Slug> {
  return { slug, ...definition }
}

export function defineAgentModule<const Guides extends readonly AgentGuide[]>(moduleUrl: string, guides: Guides) {
  return { guides: guides.map((guide: Guides[number]) => ({ ...guide, moduleUrl })) }
}
