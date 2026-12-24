import LoginForm from './components/LoginForm';
import { AuthPageBackground } from '../../components/AuthPageBackground';
import { NoIndex } from '../../components/NoIndex/NoIndex';

export function LoginPage() {
  return (
    <AuthPageBackground>
      <NoIndex />
      <LoginForm />
    </AuthPageBackground>
  );
}
