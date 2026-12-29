package handler

import "go-backend/internal/store/repo"

type tunnelTrafficDelta struct {
	bytesIn  int64
	bytesOut int64
}

type flowUploadBatch struct {
	flowDeltas     []repo.FlowUploadCounterDelta
	forwardTraffic map[int64]tunnelTrafficDelta
}
