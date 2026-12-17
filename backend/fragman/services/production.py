"""
Atomic bulk-ml batch production service for Fragman.
Blending a preset produces bulk finished fragrance liquid in ml (e.g. 500 ml),
deducting exact ml of oils, alcohol, and additives from FragmanRawMaterial.
Bottles (10ml, 20ml, 30ml, 50ml, 100ml) are chosen at POS billing time.
"""
from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from ..models import (
    FragmanPerfumePreset,
    FragmanRawMaterial,
    FragmanRawMaterialMovement,
    FragmanProductionBatch,
)


def produce_perfume_batch(preset_id, volume_ml, location='store', staff=None, notes='', made_at=None):
    """
    Blend `volume_ml` of a perfume preset into a single tracked bulk-ml batch.
    """
    try:
        vol = Decimal(str(volume_ml)).quantize(Decimal('0.001'))
    except Exception:
        raise ValidationError({"volume_ml": "Invalid volume in ml."})
    if vol <= 0:
        raise ValidationError({"volume_ml": "Volume to produce must be greater than 0 ml."})

    if location not in (FragmanProductionBatch.LOCATION_STORE, FragmanProductionBatch.LOCATION_STORAGE):
        location = FragmanProductionBatch.LOCATION_STORE

    staff_id = getattr(staff, 'staff_id', '') or ''
    staff_name = getattr(staff, 'name', '') or 'Staff'
    batch_timestamp = made_at or timezone.now()

    with transaction.atomic():
        preset = (
            FragmanPerfumePreset.objects
            .prefetch_related('ingredients__raw_material')
            .filter(id=preset_id, is_active=True)
            .first()
        )
        if not preset:
            raise ValidationError({"preset": "Active perfume preset not found."})

        ingredients = list(preset.ingredients.select_related('raw_material').all())
        if not ingredients:
            raise ValidationError({"preset": f"Preset '{preset.name}' has no formula ingredients."})

        total_pct = sum((Decimal(ing.percentage) for ing in ingredients), Decimal('0.00'))
        if total_pct != Decimal('100.00'):
            raise ValidationError({"preset": f"Preset '{preset.name}' percentages total {total_pct}% instead of 100.00%."})

        rm_ids = sorted({ing.raw_material_id for ing in ingredients})
        locked_materials = {
            rm.id: rm
            for rm in FragmanRawMaterial.objects.select_for_update().filter(id__in=rm_ids).order_by('id')
        }

        shortfalls = []
        for ing in ingredients:
            rm = locked_materials[ing.raw_material_id]
            req_ml = (vol * Decimal(ing.percentage) / Decimal('100')).quantize(Decimal('0.001'))
            if Decimal(rm.stock_qty) < req_ml:
                shortfalls.append({
                    'material_id': rm.id,
                    'material_name': rm.name,
                    'unit': rm.unit,
                    'required': str(req_ml),
                    'available': str(rm.stock_qty),
                })

        if shortfalls:
            summary = "; ".join(
                f"{s['material_name']}: need {s['required']} {s['unit']}, have {s['available']} {s['unit']}"
                for s in shortfalls
            )
            raise ValidationError({
                "detail": f"Insufficient raw materials: {summary}",
                "shortfalls": shortfalls,
            })

        batch = FragmanProductionBatch(
            preset=preset,
            preset_name_snapshot=preset.name,
            product_name_snapshot=preset.name,
            volume_produced_ml=vol,
            volume_remaining_ml=vol,
            total_volume_ml=vol,
            made_at=batch_timestamp,
            location=location,
            status=FragmanProductionBatch.STATUS_ACTIVE,
            produced_by_staff_id=staff_id,
            produced_by_name=staff_name,
            notes=notes or '',
        )
        batch.save()

        breakdown = []
        batch_total_cost = Decimal('0.00')

        for ing in ingredients:
            rm = locked_materials[ing.raw_material_id]
            deduct_ml = (vol * Decimal(ing.percentage) / Decimal('100')).quantize(Decimal('0.001'))
            line_cost = (deduct_ml * Decimal(rm.cost_per_unit)).quantize(Decimal('0.01'))
            batch_total_cost += line_cost

            rm.stock_qty = (Decimal(rm.stock_qty) - deduct_ml).quantize(Decimal('0.001'))
            rm.save(update_fields=['stock_qty', 'updated_at'])

            FragmanRawMaterialMovement.objects.create(
                raw_material=rm,
                movement_type=FragmanRawMaterialMovement.MOVE_PRODUCTION,
                quantity_change=-deduct_ml,
                balance_after=rm.stock_qty,
                unit_cost_snapshot=rm.cost_per_unit,
                total_cost_impact=-line_cost,
                reference=batch.batch_number,
                performed_by_staff_id=staff_id,
                performed_by_name=staff_name,
                notes=f"Blended {vol:g} ml of {preset.name}",
            )

            breakdown.append({
                'material_id': rm.id,
                'name': rm.name,
                'material_type': rm.material_type,
                'unit': rm.unit,
                'percentage': str(ing.percentage),
                'deducted_qty': str(deduct_ml),
                'cost_per_unit': str(rm.cost_per_unit),
                'cost': str(line_cost),
            })

        cost_per_ml = (batch_total_cost / vol).quantize(Decimal('0.0001'))
        batch.ingredient_breakdown = breakdown
        batch.total_raw_material_cost = batch_total_cost.quantize(Decimal('0.01'))
        batch.cost_per_ml = cost_per_ml
        batch.save(update_fields=['ingredient_breakdown', 'total_raw_material_cost', 'cost_per_ml'])

        return batch


def reverse_production_batch(batch_id, staff=None, reason=''):
    """
    Reverses an untouched bulk batch (volume_remaining_ml == volume_produced_ml),
    restoring exact ml to raw materials.
    """
    staff_id = getattr(staff, 'staff_id', '') or ''
    staff_name = getattr(staff, 'name', '') or 'Staff'

    with transaction.atomic():
        batch = FragmanProductionBatch.objects.select_for_update().filter(id=batch_id).first()
        if not batch:
            raise ValidationError({"detail": "Production batch not found."})
        if batch.status == FragmanProductionBatch.STATUS_REVERSED:
            raise ValidationError({"detail": "This batch has already been reversed."})
        if Decimal(batch.volume_remaining_ml) != Decimal(batch.volume_produced_ml):
            sold_ml = Decimal(batch.volume_produced_ml) - Decimal(batch.volume_remaining_ml)
            raise ValidationError({
                "detail": f"Cannot reverse batch {batch.batch_number}: {sold_ml:g} ml has already been sold."
            })

        breakdown = batch.ingredient_breakdown or []
        rm_ids = sorted({int(item['material_id']) for item in breakdown if item.get('material_id')})
        locked_rms = {
            rm.id: rm
            for rm in FragmanRawMaterial.objects.select_for_update().filter(id__in=rm_ids).order_by('id')
        }

        for item in breakdown:
            rm_id = int(item.get('material_id', 0))
            rm = locked_rms.get(rm_id)
            if not rm:
                continue
            restore_qty = Decimal(str(item.get('deducted_qty', '0')))
            restore_cost = Decimal(str(item.get('cost', '0')))
            rm.stock_qty = (Decimal(rm.stock_qty) + restore_qty).quantize(Decimal('0.001'))
            rm.save(update_fields=['stock_qty', 'updated_at'])

            FragmanRawMaterialMovement.objects.create(
                raw_material=rm,
                movement_type=FragmanRawMaterialMovement.MOVE_REVERSAL,
                quantity_change=restore_qty,
                balance_after=rm.stock_qty,
                unit_cost_snapshot=Decimal(str(item.get('cost_per_unit', rm.cost_per_unit))),
                total_cost_impact=restore_cost,
                reference=batch.batch_number,
                performed_by_staff_id=staff_id,
                performed_by_name=staff_name,
                notes=reason or f"Reversed batch {batch.batch_number}",
            )

        batch.volume_remaining_ml = Decimal('0.000')
        batch.status = FragmanProductionBatch.STATUS_REVERSED
        batch.notes = (batch.notes + f"\n[Reversed by {staff_name}: {reason}]").strip()
        batch.save(update_fields=['volume_remaining_ml', 'status', 'notes'])

        return batch
