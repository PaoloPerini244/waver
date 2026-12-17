import { createBrowserRouter } from 'react-router';
import { AcceptInvitationPage } from './pages/accept-invitation-page.tsx';
import { AccountPage } from './pages/account-page.tsx';
import { BookingTokenPage } from './pages/booking/booking-token-page.tsx';
import { PublicBusinessPage } from './pages/booking/public-business-page.tsx';
import { ForgotPasswordPage } from './pages/forgot-password-page.tsx';
import { HomePage } from './pages/home-page.tsx';
import { LoginPage } from './pages/login-page.tsx';
import { NewBusinessPage } from './pages/new-business-page.tsx';
import { NotFoundPage } from './pages/not-found-page.tsx';
import { AgendaSection } from './pages/panel/agenda-section.tsx';
import { AuditSection } from './pages/panel/audit-section.tsx';
import { BusinessSection } from './pages/panel/business-section.tsx';
import { CustomersSection } from './pages/panel/customers-section.tsx';
import { CustomFieldsSection } from './pages/panel/custom-fields-section.tsx';
import { PanelPage } from './pages/panel/panel-page.tsx';
import { ReceiptsSection } from './pages/panel/receipts-section.tsx';
import { ResourcesSection } from './pages/panel/resources-section.tsx';
import { ServicesSection } from './pages/panel/services-section.tsx';
import { SettingsSection } from './pages/panel/settings-section.tsx';
import { TeamSection } from './pages/panel/team-section.tsx';
import { TimeOffSection } from './pages/panel/time-off-section.tsx';
import { PlatformPage } from './pages/platform/platform-page.tsx';
import { TryBotPage } from './pages/try-bot-page.tsx';
import { PrivacyPage } from './pages/privacy-page.tsx';
import { RegisterPage } from './pages/register-page.tsx';
import { ResetPasswordPage } from './pages/reset-password-page.tsx';
import { VerifyEmailPage } from './pages/verify-email-page.tsx';

// Las rutas de los enlaces de mail (/verificar-mail, /restablecer-clave, /invitacion) las arma la API.
export const router = createBrowserRouter([
  { path: '/', element: <HomePage /> },
  { path: '/registro', element: <RegisterPage /> },
  { path: '/entrar', element: <LoginPage /> },
  { path: '/recuperar-clave', element: <ForgotPasswordPage /> },
  { path: '/restablecer-clave', element: <ResetPasswordPage /> },
  { path: '/verificar-mail', element: <VerifyEmailPage /> },
  { path: '/cuenta', element: <AccountPage /> },
  { path: '/negocios/nuevo', element: <NewBusinessPage /> },
  { path: '/invitacion', element: <AcceptInvitationPage /> },
  { path: '/turnos/ver', element: <BookingTokenPage /> },
  { path: '/privacidad', element: <PrivacyPage /> },
  { path: '/probar', element: <TryBotPage /> },
  { path: '/plataforma', element: <PlatformPage /> },
  { path: '/plataforma/negocios', element: <PlatformPage section="businesses" /> },
  { path: '/plataforma/negocios/:id', element: <PlatformPage section="business" /> },
  { path: '/plataforma/cuentas', element: <PlatformPage section="users" /> },
  { path: '/plataforma/seguridad', element: <PlatformPage section="security" /> },
  { path: '/plataforma/auditoria', element: <PlatformPage section="audit" /> },
  { path: '/plataforma/operacion', element: <PlatformPage section="operation" /> },
  { path: '/plataforma/privacidad', element: <PlatformPage section="privacy" /> },
  {
    path: '/panel/:businessId',
    element: <PanelPage />,
    children: [
      { index: true, element: <BusinessSection /> },
      { path: 'agenda', element: <AgendaSection /> },
      { path: 'clientes', element: <CustomersSection /> },
      { path: 'comprobantes', element: <ReceiptsSection /> },
      { path: 'auditoria', element: <AuditSection /> },
      { path: 'reglas', element: <SettingsSection /> },
      { path: 'servicios', element: <ServicesSection /> },
      { path: 'recursos', element: <ResourcesSection /> },
      { path: 'campos', element: <CustomFieldsSection /> },
      { path: 'bloqueos', element: <TimeOffSection /> },
      { path: 'equipo', element: <TeamSection /> },
    ],
  },
  // Página pública del negocio: los slugs no pueden ser rutas propias (`reservedSlugs`).
  { path: '/:slug', element: <PublicBusinessPage /> },
  { path: '*', element: <NotFoundPage /> },
]);
