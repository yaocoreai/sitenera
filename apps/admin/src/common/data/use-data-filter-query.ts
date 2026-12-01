import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { queueDataFilterSearch } from "@admin/common/data/data-filter-navigation";
import {
  readDataFilterSearch,
  restoreLocalFilterValues,
  writeDataFilterSearch,
  type AppDataFilterSearchField,
} from "@admin/common/data/data-filter-search";
import type { AppDataFilterUrlQuery } from "@admin/common/data/types";

export function useAppDataFilterQuery<TValues extends object>({
  urlQuery = true,
  defaults,
  fields,
}: {
  urlQuery?: AppDataFilterUrlQuery;
  defaults: TValues;
  fields: readonly AppDataFilterSearchField[];
}) {
  const param = urlQuery === false ? undefined : typeof urlQuery === "string" && urlQuery ? urlQuery : "filters";
  const location = useLocation();
  const locationSearch = location.search;
  const navigate = useNavigate();
  const navigation = useRef<{ location: typeof location; navigate: typeof navigate; param: typeof param } | null>(null);
  const params = useMemo(() => new URLSearchParams(locationSearch), [locationSearch]);
  const search = param ? params.get(param) ?? undefined : undefined;
  const lastApplied = useRef(defaults);
  const [submission, setSubmission] = useState<{ param: typeof param; values?: TValues }>({ param });
  if (submission.param !== param) {
    setSubmission({
      param,
      values: !param || !submission.param ? lastApplied.current : undefined,
    });
  }
  const submitted = submission.values;
  const urlValues = useMemo(
    () => readDataFilterSearch(search, defaults, fields),
    [search, defaults, fields],
  );
  const values = useMemo(
    () => param && submitted ? restoreLocalFilterValues(urlValues, submitted, fields) : submitted ?? urlValues,
    [fields, param, submitted, urlValues],
  );
  useLayoutEffect(() => {
    navigation.current = { location, navigate, param };
    lastApplied.current = values;
    return () => { navigation.current = null; };
  }, [location, navigate, param, values]);

  function setValues(nextValues: TValues) {
    const current = navigation.current;
    if (!current || current.param !== param) return;
    setSubmission({ param, values: nextValues });
    if (param) queueDataFilterSearch(current.location, current.navigate, param, writeDataFilterSearch(nextValues, defaults, fields));
  }

  function reset() {
    const current = navigation.current;
    if (!current || current.param !== param) return;
    setSubmission({ param });
    if (param) queueDataFilterSearch(current.location, current.navigate, param, undefined);
  }

  return { search, urlValues, values, setValues, reset };
}
