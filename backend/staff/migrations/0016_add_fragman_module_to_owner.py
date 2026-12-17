from django.db import migrations


def add_fragman_to_owners(apps, schema_editor):
    StaffRole = apps.get_model('staff', 'StaffRole')
    for role in StaffRole.objects.filter(is_owner=True):
        mods = list(role.allowed_modules or [])
        if 'fragman' not in mods:
            mods.append('fragman')
            role.allowed_modules = mods
            role.save(update_fields=['allowed_modules'])


def remove_fragman_from_owners(apps, schema_editor):
    StaffRole = apps.get_model('staff', 'StaffRole')
    for role in StaffRole.objects.filter(is_owner=True):
        mods = [m for m in (role.allowed_modules or []) if m != 'fragman']
        role.allowed_modules = mods
        role.save(update_fields=['allowed_modules'])


class Migration(migrations.Migration):

    dependencies = [
        ('staff', '0015_supportticket_supportticketlog'),
    ]

    operations = [
        migrations.RunPython(add_fragman_to_owners, reverse_code=remove_fragman_from_owners),
    ]
