import { Navigate, useLocation } from "react-router";

export default function AnalyticsTechnologyPage() {
  const location = useLocation();
  return <Navigate to={`/cms/analytics/audience${location.search}`} replace />;
}
