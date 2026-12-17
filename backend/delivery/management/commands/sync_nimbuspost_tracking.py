from django.core.management.base import BaseCommand
from delivery.models import DeliveryShipment
from delivery.services import DeliveryProviderError, sync_shipment_tracking


class Command(BaseCommand):
    help = "Polls courier tracking status for active NimbusPost shipments (webhook fallback)."

    def handle(self, *args, **options):
        active_statuses = [
            DeliveryShipment.STATUS_BOOKED,
            DeliveryShipment.STATUS_MANIFESTED,
            DeliveryShipment.STATUS_PICKUP_SCHEDULED,
            DeliveryShipment.STATUS_PICKED_UP,
            DeliveryShipment.STATUS_IN_TRANSIT,
            DeliveryShipment.STATUS_OUT_FOR_DELIVERY,
            DeliveryShipment.STATUS_NDR,
            DeliveryShipment.STATUS_RTO_INITIATED,
        ]
        shipments = DeliveryShipment.objects.filter(
            approval_status=DeliveryShipment.APPROVAL_APPROVED,
            delivery_status__in=active_statuses,
        ).exclude(awb_number='')

        synced = 0
        failed = 0
        for s in shipments:
            try:
                sync_shipment_tracking(s.id)
                synced += 1
            except DeliveryProviderError as exc:
                failed += 1
                self.stderr.write(f"Failed syncing AWB {s.awb_number}: {exc.message}")

        self.stdout.write(self.style.SUCCESS(f"Synced {synced} shipments ({failed} failed)."))
