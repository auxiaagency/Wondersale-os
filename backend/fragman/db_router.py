"""
Optional database router enabling Fragman to run on an isolated PostgreSQL database
(`FRAGMAN_POSTGRES_DB` env var) while coexisting inside Wondersale's Django runtime.
"""
from django.conf import settings


class FragmanDatabaseRouter:
    APP_LABEL = 'fragman'
    DB_ALIAS = 'fragman'

    def _has_fragman_db(self) -> bool:
        return self.DB_ALIAS in getattr(settings, 'DATABASES', {})

    def db_for_read(self, model, **hints):
        if model._meta.app_label == self.APP_LABEL and self._has_fragman_db():
            return self.DB_ALIAS
        return None

    def db_for_write(self, model, **hints):
        if model._meta.app_label == self.APP_LABEL and self._has_fragman_db():
            return self.DB_ALIAS
        return None

    def allow_relation(self, obj1, obj2, **hints):
        if not self._has_fragman_db():
            return None
        is_f1 = obj1._meta.app_label == self.APP_LABEL
        is_f2 = obj2._meta.app_label == self.APP_LABEL
        if is_f1 and is_f2:
            return True
        if is_f1 != is_f2:
            return False
        return None

    def allow_migrate(self, db, app_label, model_name=None, **hints):
        if not self._has_fragman_db():
            return None
        if app_label == self.APP_LABEL:
            return db == self.DB_ALIAS
        if db == self.DB_ALIAS:
            return False
        return None
