"""Check source parity across the two independent Maven builds."""
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[2]
BACKEND_MESSAGING = "backend/encoding/src/main/java/com/vodplatform/encoding/messaging"
WORKER_MESSAGING = "worker/queue/src/main/java/com/vodplatform/worker/queue/messaging"
BACKEND_STORAGE = "backend/common/src/main/java/com/vodplatform/common/storage"
WORKER_STORAGE = "worker/storage/src/main/java/com/vodplatform/worker/storage"


def source(directory, name, package):
    content = (ROOT / directory / f"{name}.java").read_text(encoding="utf-8")
    return (content.replace(f"package {package};", "package parity;")
            .replace(f"import static {package}.", "import static parity."))


class BackendWorkerParityTest(unittest.TestCase):
    def test_encoding_message_and_topology(self):
        for name in ("EncodingJobMessage", "EncodingJobMessageCodec",
                     "EncodingQueueTopology", "InvalidEncodingJobMessageException"):
            with self.subTest(name=name):
                self.assertEqual(source(BACKEND_MESSAGING, name, "com.vodplatform.encoding.messaging"),
                                 source(WORKER_MESSAGING, name, "com.vodplatform.worker.queue.messaging"))

    def test_bounded_dns(self):
        self.assertEqual(self.backend_storage("BoundedStorageDns"), self.worker_storage("BoundedStorageDns"))

    def test_storage_health_indicator(self):
        # Backend probes the HLS bucket's output layout; worker probes the raw input layout.
        # Both keys are deliberately impossible for real uploads/attempts.
        backend_key = ('    // A non-UUID segment and attempt-0 cannot be a real asset/encoding attempt.\n'
                       '    static final String PROBE_KEY = "video-assets/readiness-probe/attempt-0/never-written";')
        worker_key = ('    // The non-UUID first segment cannot collide with a generated raw key.\n'
                      '    static final String PROBE_KEY = "readiness-probe/never-written";')
        backend = self.backend_storage("StorageHealthIndicator")
        worker = self.worker_storage("StorageHealthIndicator")
        self.assertIn(backend_key, backend)
        self.assertIn(worker_key, worker)
        self.assertEqual(backend.replace(backend_key, "    // Runtime-specific probe key"),
                         worker.replace(worker_key, "    // Runtime-specific probe key"))

    def backend_storage(self, name):
        return source(BACKEND_STORAGE, name, "com.vodplatform.common.storage")

    def worker_storage(self, name):
        return source(WORKER_STORAGE, name, "com.vodplatform.worker.storage")
