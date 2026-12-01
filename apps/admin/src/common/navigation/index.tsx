import { forwardRef, useMemo } from 'react';
import {
  Link as RouterLink,
  useLocation,
  useNavigate,
  useSearchParams as useRouterSearchParams,
  type LinkProps as RouterLinkProps,
} from 'react-router';

type LinkProps = Omit<RouterLinkProps, 'to'> & {
  href: RouterLinkProps['to'];
};

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, ...props },
  ref,
) {
  return <RouterLink ref={ref} to={href} {...props} />;
});

export default Link;

export function usePathname() {
  return useLocation().pathname;
}

export function useSearchParams() {
  const [searchParams] = useRouterSearchParams();
  return searchParams;
}

export function useNavigationState<TState = unknown>() {
  return useLocation().state as TState | null;
}

export function useRouter() {
  const navigate = useNavigate();

  return useMemo(
    () => ({
      push: (href: string, state?: unknown) => navigate(href, { state }),
      replace: (href: string, state?: unknown) => navigate(href, { replace: true, state }),
      back: () => navigate(-1),
      forward: () => navigate(1),
    }),
    [navigate],
  );
}
