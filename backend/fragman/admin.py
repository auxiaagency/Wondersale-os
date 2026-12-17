from django.contrib import admin
from .models import (
    FragmanStoreConfig,
    FragmanRawMaterial,
    FragmanRawMaterialMovement,
    FragmanPerfumePreset,
    FragmanPresetIngredient,
    FragmanProduct,
    FragmanProductionBatch,
    FragmanCustomer,
    FragmanSaleOrder,
    FragmanSaleOrderItem,
    FragmanDailyRegisterShift,
    FragmanCounterPayout,
    FragmanOperatingExpense,
    FragmanOwnerExpenseRecord,
)

admin.site.register(FragmanStoreConfig)
admin.site.register(FragmanRawMaterial)
admin.site.register(FragmanRawMaterialMovement)
admin.site.register(FragmanPerfumePreset)
admin.site.register(FragmanPresetIngredient)
admin.site.register(FragmanProduct)
admin.site.register(FragmanProductionBatch)
admin.site.register(FragmanCustomer)
admin.site.register(FragmanSaleOrder)
admin.site.register(FragmanSaleOrderItem)
admin.site.register(FragmanDailyRegisterShift)
admin.site.register(FragmanCounterPayout)
admin.site.register(FragmanOperatingExpense)
admin.site.register(FragmanOwnerExpenseRecord)
