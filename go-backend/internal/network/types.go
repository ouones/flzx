package network

import "context"

// Snapshot is the authorized forwarding network view returned by
// /api/v1/network/snapshot. It is derived from single-hop forward rules; it is
// never a second configuration source.
type Snapshot struct {
	Revision      string                   `json:"revision"`
	Scope         string                   `json:"scope"`
	GeneratedAt   int64                    `json:"generatedAt"`
	Nodes         []NodeRef                `json:"nodes"`
	ExternalNodes []ExternalNode           `json:"externalNodes"`
	Segments      []Segment                `json:"segments"`
	Links         []Link                   `json:"links"`
	Results       map[string]SegmentResult `json:"results"`
}

type NodeRef struct {
	ID            int64  `json:"id"`
	Name          string `json:"name"`
	Status        int    `json:"status"`
	CountryCode   string `json:"countryCode,omitempty"`
	CountrySource string `json:"countrySource,omitempty"`
	CountryName   string `json:"countryName,omitempty"`
}

type ExternalNode struct {
	ID            string `json:"id"`
	Host          string `json:"host"`
	IP            string `json:"ip"`
	Ports         []int  `json:"ports"`
	CountryCode   string `json:"countryCode,omitempty"`
	CountrySource string `json:"countrySource,omitempty"`
	CountryName   string `json:"countryName,omitempty"`
}

type Entry struct {
	ID            string   `json:"id"`
	ForwardID     int64    `json:"forwardId"`
	NodeID        int64    `json:"nodeId"`
	NodeName      string   `json:"nodeName"`
	IP            string   `json:"ip"`
	Addresses     []string `json:"addresses"`
	Port          int      `json:"port"`
	BindIP        string   `json:"bindIp"`
	Wildcard      bool     `json:"wildcard"`
	Protocols     []string `json:"protocols"`
	TCPSupported  bool     `json:"tcpSupported"`
	CountryCode   string   `json:"countryCode,omitempty"`
	CountrySource string   `json:"countrySource,omitempty"`
}

type Target struct {
	Index            int    `json:"index"`
	Count            int    `json:"count"`
	Host             string `json:"host"`
	Raw              string `json:"raw"`
	IP               string `json:"ip"`
	Port             int    `json:"port"`
	Kind             string `json:"kind"`
	NodeID           *int64 `json:"nodeId,omitempty"`
	Managed          bool   `json:"managed,omitempty"`
	ExternalNodeID   string `json:"externalNodeId,omitempty"`
	CountryCode      string `json:"countryCode,omitempty"`
	CountrySource    string `json:"countrySource,omitempty"`
	CountryName      string `json:"countryName,omitempty"`
	ResolutionSource string `json:"resolutionSource,omitempty"`
	IXEntry          bool   `json:"ixEntry,omitempty"`
}

type Segment struct {
	ID            string   `json:"id"`
	ForwardID     int64    `json:"forwardId"`
	ForwardName   string   `json:"forwardName"`
	TunnelID      int64    `json:"tunnelId"`
	TunnelName    string   `json:"tunnelName"`
	UserID        int64    `json:"userId,omitempty"`
	UserName      string   `json:"userName,omitempty"`
	Strategy      string   `json:"strategy"`
	Status        int      `json:"status"`
	Paused        bool     `json:"paused"`
	SavePending   bool     `json:"savePending,omitempty"`
	Entry         Entry    `json:"entry"`
	Target        Target   `json:"target"`
	LinkState     string   `json:"linkState"`
	ResolvedCount int      `json:"resolvedCount"`
	Protocols     []string `json:"protocols"`
	TCPSupported  bool     `json:"tcpSupported"`
}

type Link struct {
	UpstreamSegmentID   string `json:"upstreamSegmentId"`
	EntryID             string `json:"entryId"`
	ForwardID           int64  `json:"forwardId"`
	Source              string `json:"source,omitempty"`
	MarkerID            int64  `json:"markerId,omitempty"`
	UpstreamForwardID   int64  `json:"upstreamForwardId,omitempty"`
	UpstreamTargetIndex *int   `json:"upstreamTargetIndex,omitempty"`
	UpstreamTarget      string `json:"upstreamTarget,omitempty"`
}

type SegmentResult struct {
	Status    string   `json:"status"`
	LatencyMs *float64 `json:"latencyMs"`
	CheckedAt int64    `json:"checkedAt,omitempty"`
	ExpiresAt int64    `json:"expiresAt,omitempty"`
	Message   string   `json:"message,omitempty"`
}

// Input is the data loaded inside one authorized read. The builder performs no
// database access; DNS goes through Resolve so tests can supply fixed answers.
type Input struct {
	Context   context.Context
	ActorID   int64
	ActorRole int
	ScopeKey  string
	Now       int64

	Forwards     []Forward
	Ports        map[int64][]EntryPort
	Nodes        map[int64]Node
	Tunnels      map[int64]Tunnel
	PortLinks    []PortLink
	TargetLabels []TargetLabel

	Resolve Resolver
	// ResolveFor resolves a target name for one rule. When set it takes
	// precedence over Resolve and lets the caller apply the rule owner's
	// address validation and runtime resolution snapshot.
	ResolveFor func(ctx context.Context, forwardID, ownerUserID int64, host string, port int) ([]string, error)
	// ResolveLocation resolves an address flag. ownerNodeID is non-zero for a
	// rule entry explicitly owned by that server; targets pass zero and only
	// inherit a manual override when the address has one unambiguous owner.
	ResolveLocation func(host string, ownerNodeID int64) GeoLocation
}

type Resolver func(ctx context.Context, host string, port int) ([]string, error)

type GeoLocation struct {
	CountryCode   string
	CountrySource string
	CountryName   string
}

type Forward struct {
	ID            int64
	UserID        int64
	UserName      string
	Name          string
	TunnelID      int64
	TunnelName    string
	RemoteAddr    string
	Strategy      string
	Status        int
	PauseReason   string
	PausePending  int
	ResumePending int
	Inx           int
	SavePending   bool
}

type PortLink struct {
	ID                  int64
	UpstreamForwardID   int64
	UpstreamTargetIndex int
	UpstreamHost        string
	UpstreamPort        int
	DownstreamForwardID int64
	DownstreamNodeID    int64
	DownstreamPort      int
}

type TargetLabel struct {
	ForwardID int64
	Host      string
	Port      int
}

type EntryPort struct {
	ForwardID int64
	NodeID    int64
	Port      int
	BindIP    string
	// Protocol is the stored chain protocol. Legacy values (including bare
	// tcp/udp) keep realm's historical TCP+UDP listener; explicit tcp-only /
	// udp-only markers select one protocol.
	Protocol string
}

type Node struct {
	ID            int64
	Name          string
	Status        int
	ServerIP      string
	ServerIPv4    string
	ServerIPv6    string
	ExtraIPs      string
	TCPListenAddr string
	UDPListenAddr string
	CountryCode   string
	CountrySource string
	CountryName   string
}

type Tunnel struct {
	ID           int64
	Name         string
	Status       int
	IPPreference string
}
