import { t, msg } from "@admin/common/i18n";
import Link from '@admin/common/navigation';
import { TriangleAlert } from 'lucide-react';
import { ADMIN_DEFAULT_HOME_PATH } from '@admin/config/auth';
import { Button } from '@admin/common/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@admin/common/ui/empty';

type ErrorPageProps = {
  error: Error & { digest?: string };
  reset: () => void;
};

export default function ErrorPage({ error, reset }: ErrorPageProps) {
  return (
    <main className='flex min-h-screen items-center justify-center p-6'>
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant='error'>
            <TriangleAlert className='size-5' />
          </EmptyMedia>
          <EmptyTitle>{t("Something went wrong")}</EmptyTitle>
          <EmptyDescription>
            {t(error.message || msg("An unexpected error occurred. Contact your administrator."))}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className='mt-2 flex flex-row justify-center gap-2'>
          <Button variant='outline' size='sm' className='px-8 py-5' onClick={() => reset()}>
            {t("Try again")}</Button>
          <Button asChild size='sm' className='px-8 py-5'>
            <Link href={ADMIN_DEFAULT_HOME_PATH}>{t("Return to dashboard")}</Link>
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  );
}
