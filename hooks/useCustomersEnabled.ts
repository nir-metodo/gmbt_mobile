import { useAuthStore } from '../stores/authStore';
import { hasPermission } from '../constants/permissions';

/**
 * Customers module gate: the org feature toggle `enableCustomers` (default ON, switched off only explicitly by an admin)
 * AND the user's `customers` permission. Used by the More menu mirror and the "convert to customer" actions.
 */
export function useCustomersEnabled(): boolean {
  const enabled = useAuthStore((s) => s.orgFeatureToggles['enableCustomers'] !== false);
  const user = useAuthStore((s) => s.user);
  return enabled && hasPermission(user?.Permissions, user?.SecurityRole, 'customers');
}
