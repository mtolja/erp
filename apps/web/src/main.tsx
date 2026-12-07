import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/space-grotesk/700.css';
import './styles.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { AuthProvider } from './auth/auth';
import { I18nProvider } from './i18n/i18n';
import { Shell } from './layout/Shell';
import { NAV } from './layout/nav';
import { Placeholder } from './pages/Placeholder';
import { ApprovalsPage } from './pages/approvals/ApprovalsPage';
import { CatalogItemPage } from './pages/catalog/CatalogItemPage';
import { CatalogList } from './pages/catalog/CatalogList';
import { ContractPage } from './pages/contracts/ContractPage';
import { CustomerList } from './pages/customers/CustomerList';
import { CustomerPage } from './pages/customers/CustomerPage';
import { InvoicesPage } from './pages/runs/InvoicesPage';
import { InvoicePreviewPage } from './pages/runs/InvoicePreviewPage';
import { RunPage } from './pages/runs/RunPage';
import { RunsPage } from './pages/runs/RunsPage';
import { DeliveryPage } from './pages/delivery/DeliveryPage';
import { MerPage } from './pages/delivery/MerPage';
import { SupplierInvoicePage } from './pages/payables/SupplierInvoicePage';
import { SupplierInvoicesPage } from './pages/payables/SupplierInvoicesPage';
import { SuppliersPage } from './pages/payables/SuppliersPage';
import { CompliancePage } from './pages/compliance/CompliancePage';
import { ReceivablesPage } from './pages/receivables/ReceivablesPage';
import { UsagePage } from './pages/usage/UsagePage';
import { EmailSettingsPage } from './pages/settings/EmailSettings';
import { SettingsPage } from './pages/settings/SettingsPage';
import { TemplatesPage } from './pages/settings/TemplateSettings';
import { TaxPage } from './pages/tax/TaxPage';

/** Screens that exist; the rest of the navigation shows a placeholder until built. */
const SCREENS: Record<string, JSX.Element> = {
  '/approvals': <ApprovalsPage />,
  '/catalog': <CatalogList />,
  '/customers': <CustomerList />,
  '/runs': <RunsPage />,
  '/invoices': <InvoicesPage />,
  '/settings': <SettingsPage />,
  '/tax': <TaxPage />,
  '/templates': <TemplatesPage />,
  '/mer': <MerPage />,
  '/delivery': <DeliveryPage />,
  '/email-settings': <EmailSettingsPage />,
  '/ar': <ReceivablesPage />,
  '/usage': <UsagePage />,
  '/ap': <SupplierInvoicesPage />,
  '/suppliers': <SuppliersPage />,
  '/compliance': <CompliancePage />,
};

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Shell />}>
              {NAV.flatMap((g) => g.items).map((i) => (
                <Route key={i.path} path={i.path} element={SCREENS[i.path] ?? <Placeholder hr={i.hr} en={i.en} />} />
              ))}
              <Route path="/catalog/:id" element={<CatalogItemPage />} />
              <Route path="/customers/:id" element={<CustomerPage />} />
              <Route path="/contracts/:id" element={<ContractPage />} />
              <Route path="/runs/:id" element={<RunPage />} />
              <Route path="/invoices/:id" element={<InvoicePreviewPage />} />
              <Route path="/ap/:id" element={<SupplierInvoicePage />} />
            </Route>
          </Routes>
        </BrowserRouter>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>
  </StrictMode>,
);
