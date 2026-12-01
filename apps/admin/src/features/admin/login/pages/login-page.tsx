import { useState } from 'react';

import { ForgotPasswordForm } from '../components/forgot-password-form';
import { LoginForm } from '../components/login-form';

export default function LoginPage() {
  const [mode, setMode] = useState<'sign-in' | 'reset'>('sign-in');

  return (
    <main className='flex min-h-svh items-center justify-center bg-background p-6'>
      <div className='w-full max-w-sm'>
        {mode === 'reset' ? (
          <ForgotPasswordForm onBack={() => setMode('sign-in')} />
        ) : (
          <LoginForm onForgotPassword={() => setMode('reset')} />
        )}
      </div>
    </main>
  );
}
