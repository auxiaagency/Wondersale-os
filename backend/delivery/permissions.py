from rest_framework import permissions
from staff.services.auth import get_current_staff


class CanManageDelivery(permissions.BasePermission):
    """
    Allows access strictly to active authenticated staff members authorized for
    online website/delivery operations (Store Owners, Managers, or roles with
    'website' / 'delivery' module permissions).
    """
    message = "Access restricted: Staff authentication with Website/Delivery module access is required."

    def has_permission(self, request, view):
        staff = get_current_staff(request)
        if not staff or not staff.is_active:
            return False
        request.staff_member = staff
        if staff.is_owner:
            return True
        role = getattr(staff, 'role', None)
        if not role:
            return False
        allowed = getattr(role, 'allowed_modules', None) or []
        if 'website' in allowed or 'delivery' in allowed:
            return True
        if getattr(role, 'can_access_staff', False):
            return True
        return False
