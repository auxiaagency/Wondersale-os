"""
Isolated RBAC permissions for Fragman API endpoints.
Uses staff auth adapter now so it can be swapped cleanly when Fragman is hosted separately.
"""
from rest_framework import permissions
from staff.services.auth import get_current_staff


class HasFragmanAccess(permissions.BasePermission):
    message = "Access restricted: Your role does not have permission to access Fragman."

    def has_permission(self, request, view):
        staff = get_current_staff(request)
        if not staff or not staff.is_active:
            return False
        request.staff_member = staff
        if getattr(staff, 'is_owner', False):
            return True
        role = getattr(staff, 'role', None)
        allowed = (getattr(role, 'allowed_modules', None) or []) if role else []
        return 'fragman' in allowed


def is_fragman_admin_or_owner(staff) -> bool:
    if not staff or not staff.is_active:
        return False
    if getattr(staff, 'is_owner', False):
        return True
    role = getattr(staff, 'role', None)
    if not role:
        return False
    if getattr(role, 'is_owner', False) or getattr(role, 'is_admin', False) or getattr(role, 'can_access_staff', False):
        return True
    role_name = (getattr(role, 'name', '') or '').strip().lower()
    return any(kw in role_name for kw in ('owner', 'admin', 'administrator', 'manager'))


def is_fragman_head_cashier_or_owner(staff) -> bool:
    if not staff or not staff.is_active:
        return False
    if getattr(staff, 'is_owner', False):
        return True
    role = getattr(staff, 'role', None)
    if not role:
        return False
    return getattr(role, 'is_owner', False) or getattr(role, 'cashier_role', '') == 'head_cashier'


def is_fragman_strict_admin(staff) -> bool:
    """Allows destructive admin actions strictly for Owner or Admin accounts."""
    if not staff or not staff.is_active:
        return False
    if getattr(staff, 'is_owner', False):
        return True
    role = getattr(staff, 'role', None)
    if not role:
        return False
    if getattr(role, 'is_owner', False) or getattr(role, 'is_admin', False):
        return True
    role_name = (getattr(role, 'name', '') or '').strip().lower()
    return any(kw in role_name for kw in ('owner', 'admin', 'administrator'))
