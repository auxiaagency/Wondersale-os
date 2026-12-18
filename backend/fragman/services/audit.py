from ..models import FragmanAuditLog


def _staff_meta_safe(request):
    staff = getattr(request, 'staff_member', None)
    if staff is not None:
        return getattr(staff, 'staff_id', '') or str(getattr(staff, 'id', '')), getattr(staff, 'name', '') or 'Staff'
    user = getattr(request, 'user', None)
    if user is not None and getattr(user, 'is_authenticated', False):
        return str(getattr(user, 'id', '')), getattr(user, 'get_full_name', lambda: '')() or getattr(user, 'username', 'Admin')
    return '', 'System'


def record_fragman_audit(
    request,
    *,
    module,
    action,
    entity_type='',
    entity_id='',
    entity_ref='',
    summary='',
    before_data=None,
    after_data=None,
    reason='',
):
    staff_id, staff_name = _staff_meta_safe(request)
    try:
        return FragmanAuditLog.objects.create(
            module=module,
            action=action,
            entity_type=entity_type,
            entity_id=str(entity_id) if entity_id not in (None, '') else '',
            entity_ref=str(entity_ref or '')[:120],
            summary=str(summary or '')[:500],
            before_data=before_data or {},
            after_data=after_data or {},
            reason=str(reason or ''),
            performed_by_staff_id=staff_id,
            performed_by_name=staff_name,
        )
    except Exception:
        return None
