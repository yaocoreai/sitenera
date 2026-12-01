import { useSearchParams } from "react-router";
import type { AppDataViewProps } from "@admin/common/data/types";
import { msg } from "@admin/common/i18n";

export type RankFilters = { keyword: string; engine: string; follow: "all" | "followed" | "unfollowed" };
const defaults: RankFilters = { keyword: "", engine: "", follow: "all" };

export function useRankFilters(view: "discover" | "active", setPage: (page: number) => void) {
  const [params, setParams] = useSearchParams();
  const engine = params.get("engine");
  const follow = params.get("follow");
  const filters: RankFilters = {
    follow: view === "discover" && (follow === "followed" || follow === "unfollowed") ? follow : "all",
    keyword: params.get("keyword") ?? "",
    engine: view === "discover" && (engine === "google" || engine === "bing") ? engine : "",
  };
  const apply = (values: RankFilters) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({
      keyword: values.keyword.trim(),
      ...(view === "discover" ? { engine: values.engine } : {}),
      ...(view === "discover" ? { follow: values.follow !== "all" ? values.follow : "" } : {}),
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
    setPage(1);
  };
  const filterForm: NonNullable<AppDataViewProps<RankFilters>["filterForm"]> = {
    urlQuery: false,
    defaultValues: filters,
    fields: [
      { name: "keyword", label: "Keyword", type: "input", placeholder: msg("Filter keywords") },
      ...(view === "discover" ? [{ name: "engine" as const, label: "Search engine", type: "select" as const, options: [
        { label: msg("All engines"), value: "" }, { label: "Google", value: "google" }, { label: "Bing", value: "bing" },
      ] },
      { name: "follow" as const, label: msg("Follow status"), type: "select" as const, props: { clearable: false },
        options: [
          { label: msg("All"), value: "all" }, { label: msg("Followed"), value: "followed" }, { label: msg("Not followed"), value: "unfollowed" },
        ] }] : []),
    ],
    layout: { columns: { base: 1, md: 3, xl: 4 }, maxWidth: "full" },
    onSubmit: apply,
    onReset: () => apply(defaults),
  };
  return { filters, filterForm, filterCount: [filters.keyword, filters.engine, filters.follow !== "all"].filter(Boolean).length };
}
