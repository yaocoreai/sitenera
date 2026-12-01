import { InstallForm } from '../components/install-form';

export default function InstallPage() {
  return (
    <div className='flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-6 md:p-10'>
      <div className='flex w-full max-w-sm flex-col gap-6'>
        <InstallForm />
      </div>
    </div>
  );
}
