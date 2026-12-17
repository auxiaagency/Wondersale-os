"""
Atomic batch production service for Fragman.
Each bottle-size allocation (e.g. 1x100ml and 2x50ml) deducts exact ml from
raw materials (oils, alcohol, additives, optional bottle packaging) and creates
a separate FragmanProductionBatch with its own unique Batch ID.
"""
from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from ..models import (
    FragmanPerfumePreset,
    FragmanProduct,
    FragmanRawMaterial,
    FragmanRawMaterialMovement,
    FragmanProductionBatch,
)


def produce_perfume_batches(preset_id, allocations, staff=None, notes='', made_at=None):
    """
    Produce one or more bottle-size batches for a given perfume preset.
    `allocations`: list of dicts [{"product_id": <int>, "bottles_count": <int>}, ...]
    Returns list of created FragmanProductionBatch instances.
    """
    if not allocations or not isinstance(allocations, list):
        raise ValidationError({"allocations": "Specify at least one bottle size and quantity to produce."})

    staff_id = getattr(staff, 'staff_id', '') or ''
    staff_name = getattr(staff, 'name', '') or 'Staff'
    batch_timestamp = made_at or timezone.now()

    with transaction.atomic():
        preset = (
            FragmanPerfumePreset.objects
            .select_related()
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

        # Validate & aggregate allocations
        parsed_allocations = []
        product_ids = []
        for row in allocations:
            try:
                pid = int(row.get('product_id'))
                count = int(row.get('bottles_count', 0))
            except (TypeError, ValueError):
                raise ValidationError({"allocations": "Invalid product_id or bottles_count."})
            if count <= 0:
                continue
            product_ids.append(pid)
            parsed_allocations.append((pid, count))

        if not parsed_allocations:
            raise ValidationError({"allocations": "Enter at least 1 bottle to produce."})

        # Lock products
        products_map = {
            p.id: p
            for p in FragmanProduct.objects.select_for_update()
            .select_related('packaging_material')
            .filter(id__in=product_ids, is_active=True)
            .order_by('id')
        }
        for pid, _ in parsed_allocations:
            if pid not in products_map:
                raise ValidationError({"allocations": f"Finished bottle product #{pid} not found or inactive."})
            prod = products_map[pid]
            if prod.preset_id and prod.preset_id != preset.id:
                raise ValidationError({"allocations": f"Product '{prod.name}' belongs to a different preset."})

        # Collect all raw material IDs to lock deterministically
        rm_ids = {ing.raw_material_id for ing in ingredients}
        for pid, _ in parsed_allocations:
            pkg_id = products_map[pid].packaging_material_id
            if pkg_id:
                rm_ids.add(pkg_id)

        locked_materials = {
            rm.id: rm
            for rm in FragmanRawMaterial.objects.select_for_update().filter(id__in=sorted(rm_ids)).order_by('id')
        }

        # Pre-calculate total consumption across all allocations to fail cleanly before mutating
        total_required_by_rm = {rm_id: Decimal('0.000') for rm_id in rm_ids}
        for pid, count in parsed_allocations:
            prod = products_map[pid]
            total_ml = (Decimal(prod.bottle_size_ml) * Decimal(count)).quantize(Decimal('0.001'))
            for ing in ingredients:
                req_ml = (total_ml * Decimal(ing.percentage) / Decimal('100')).quantize(Decimal('0.001'))
                total_required_by_rm[ing.raw_material_id] += req_ml
            if prod.packaging_material_id:
                total_required_by_rm[prod.packaging_material_id] += Decimal(count)

        shortfalls = []
        for rm_id, req_qty in total_required_by_rm.items():
            rm = locked_materials[rm_id]
            if Decimal(rm.stock_qty) < req_qty:
                shortfalls.append({
                    'material_id': rm.id,
                    'material_name': rm.name,
                    'unit': rm.unit,
                    'required': str(req_qty),
                    'available': str(rm.stock_qty),
                    'shortfall': str((req_qty - Decimal(rm.stock_qty)).quantize(Decimal('0.001'))),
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

        # Execute deductions & create a SEPARATE FragmanProductionBatch per bottle-size allocation
        created_batches = []
        for pid, count in parsed_allocations:
            prod = products_map[pid]
            bottle_size_ml = Decimal(prod.bottle_size_ml)
            total_ml = (bottle_size_ml * Decimal(count)).quantize(Decimal('0.001'))

            # Create batch object first to assign its unique FRG-BATCH-... number
            batch = FragmanProductionBatch(
                preset=preset,
                product=prod,
                preset_name_snapshot=preset.name,
                product_name_snapshot=prod.name,
                bottle_size_ml_snapshot=bottle_size_ml,
                bottles_produced=count,
                bottles_remaining=count,
                total_volume_ml=total_ml,
                made_at=batch_timestamp,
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
                deduct_ml = (total_ml * Decimal(ing.percentage) / Decimal('100')).quantize(Decimal('0.001'))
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
                    notes=f"Produced {count} x {prod.name} ({total_ml:g} ml)",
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

            # Optional empty bottle packaging deduction
            if prod.packaging_material_id:
                pkg = locked_materials[prod.packaging_material_id]
                pkg_qty = Decimal(count)
                pkg_cost = (pkg_qty * Decimal(pkg.cost_per_unit)).quantize(Decimal('0.01'))
                batch_total_cost += pkg_cost

                pkg.stock_qty = (Decimal(pkg.stock_qty) - pkg_qty).quantize(Decimal('0.001'))
                pkg.save(update_fields=['stock_qty', 'updated_at'])

                FragmanRawMaterialMovement.objects.create(
                    raw_material=pkg,
                    movement_type=FragmanRawMaterialMovement.MOVE_PRODUCTION,
                    quantity_change=-pkg_qty,
                    balance_after=pkg.stock_qty,
                    unit_cost_snapshot=pkg.cost_per_unit,
                    total_cost_impact=-pkg_cost,
                    reference=batch.batch_number,
                    performed_by_staff_id=staff_id,
                    performed_by_name=staff_name,
                    notes=f"Packaging for {count} x {prod.name}",
                )

                breakdown.append({
                    'material_id': pkg.id,
                    'name': pkg.name,
                    'material_type': pkg.material_type,
                    'unit': pkg.unit,
                    'percentage': 'N/A',
                    'deducted_qty': str(pkg_qty),
                    'cost_per_unit': str(pkg.cost_per_unit),
                    'cost': str(pkg_cost),
                })

            cost_per_bottle = (batch_total_cost / Decimal(count)).quantize(Decimal('0.01'))
            batch.ingredient_breakdown = breakdown
            batch.total_raw_material_cost = batch_total_cost.quantize(Decimal('0.01'))
            batch.cost_per_bottle = cost_per_bottle
            batch.save(update_fields=['ingredient_breakdown', 'total_raw_material_cost', 'cost_per_bottle'])

            # Credit individual bottle product stock
            prod.stock_qty = int(prod.stock_qty or 0) + count
            prod.cost_price = cost_per_bottle
            if not prod.preset_id:
                prod.preset = preset
            prod.save(update_fields=['stock_qty', 'cost_price', 'preset', 'updated_at'])

            created_batches.append(batch)

        return created_batches


def reverse_production_batch(batch_id, staff=None, reason=''):
    """
    Reverses an untouched production batch (bottles_remaining == bottles_produced),
    restoring raw materials and deducting credited bottles from FragmanProduct.
    """
    staff_id = getattr(staff, 'staff_id', '') or ''
    staff_name = getattr(staff, 'name', '') or 'Staff'

    with transaction.atomic():
        batch = (
            FragmanProductionBatch.objects
            .select_for_update()
            .select_related('product')
            .filter(id=batch_id)
            .first()
        )
        if not batch:
            raise ValidationError({"detail": "Production batch not found."})
        if batch.status == FragmanProductionBatch.STATUS_REVERSED:
            raise ValidationError({"detail": "This batch has already been reversed."})
        if batch.bottles_remaining != batch.bottles_produced:
            raise ValidationError({
                "detail": f"Cannot reverse batch {batch.batch_number}: {batch.bottles_produced - batch.bottles_remaining} bottle(s) have already been sold."
            })

        prod = FragmanProduct.objects.select_for_update().get(id=batch.product_id)
        if prod.stock_qty < batch.bottles_produced:
            raise ValidationError({"detail": "Insufficient product stock to reverse this batch."})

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

        prod.stock_qty -= batch.bottles_produced
        prod.save(update_fields=['stock_qty', 'updated_at'])

        batch.bottles_remaining = 0
        batch.status = FragmanProductionBatch.STATUS_REVERSED
        batch.notes = (batch.notes + f"\n[Reversed by {staff_name}: {reason}]").strip()
        batch.save(update_fields=['bottles_remaining', 'status', 'notes'])

        return batch
