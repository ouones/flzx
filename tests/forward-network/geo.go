package main

import (
	"encoding/csv"
	"fmt"
	"github.com/oschwald/maxminddb-golang/v2"
	"net/netip"
	"os"
	"sort"
	"time"
)

type score struct{ total, match, unknown int }

func main() {
	db, err := maxminddb.Open("country.mmdb")
	if err != nil {
		panic(err)
	}
	defer db.Close()
	f, err := os.Open("feed.csv")
	if err != nil {
		panic(err)
	}
	defer f.Close()
	reader := csv.NewReader(f)
	reader.FieldsPerRecord = -1
	reader.Comment = '#'
	data, err := reader.ReadAll()
	if err != nil {
		panic(err)
	}
	lookup := func(ip netip.Addr) string {
		var rec struct {
			Country struct {
				ISO string `maxminddb:"iso_code"`
			} `maxminddb:"country"`
		}
		if err := db.Lookup(ip).Decode(&rec); err != nil {
			panic(err)
		}
		return rec.Country.ISO
	}
	var samples []netip.Addr
	scores := map[string]score{}
	prefixes := map[netip.Prefix]string{}
	unique := map[netip.Addr]bool{}
	for _, r := range data {
		if len(r) < 2 || len(r[1]) != 2 {
			continue
		}
		p := netip.MustParsePrefix(r[0])
		ip := p.Masked().Addr()
		if p.Bits() < ip.BitLen() {
			ip = ip.Next()
		}
		if len(r) > 2 && r[2] == "CN-HK" {
			r[1] = "HK"
		}
		prefixes[p.Masked()] = r[1]
		if !unique[ip] {
			samples = append(samples, ip)
			unique[ip] = true
		}
	}
	for _, ip := range samples {
		var expected string
		for bits := ip.BitLen(); bits >= 0; bits-- {
			if v, ok := prefixes[netip.PrefixFrom(ip, bits).Masked()]; ok {
				expected = v
				break
			}
		}
		got := lookup(ip)
		family := "v4"
		if ip.Is6() {
			family = "v6"
		}
		for _, k := range []string{"ALL", family, expected} {
			s := scores[k]
			s.total++
			if got == expected {
				s.match++
			}
			if got == "" {
				s.unknown++
			}
			scores[k] = s
		}
	}
	for _, k := range []string{"ALL", "v4", "v6", "HK", "JP", "SG", "US", "DE", "GB", "TW"} {
		s := scores[k]
		if s.total > 0 {
			fmt.Printf("%s %d/%d (%.2f%%), unknown=%d\n", k, s.match, s.total, 100*float64(s.match)/float64(s.total), s.unknown)
		}
	}
	var times []time.Duration
	for range 21 {
		start := time.Now()
		for _, ip := range samples {
			lookup(ip)
		}
		times = append(times, time.Since(start))
	}
	sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
	fmt.Println("warm pass median", times[10], "p95", times[19])
}
