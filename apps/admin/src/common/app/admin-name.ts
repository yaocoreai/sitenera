import { useEffect, useState } from "react";

import { defaultAdminName, loadAdminName } from "@admin/api/http/admin-name";

export function useAdminName() {
  const [name, setName] = useState(defaultAdminName);
  useEffect(() => {
    let active = true;
    void loadAdminName().then((value) => {
      if (active) setName(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return name;
}
