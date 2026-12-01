import { adminIconUrl } from "@admin/api/http/admin-icon";

export function LoginMark() {
  return <img src={adminIconUrl()} alt="" className="size-10 rounded-md object-contain" />;
}
